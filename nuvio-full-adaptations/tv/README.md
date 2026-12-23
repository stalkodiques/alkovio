# Nuvio Alkoscan Test TV

Adaptation expérimentale de la variante **Full** de NuvioTV pour exécuter le fournisseur Alkoscan sur la box, avec un cache privé persistant. L’identifiant `fr.alkoscan.nuviotest.tv` et le nom « Nuvio Alkoscan Test TV » permettent de conserver l’application officielle et ses données séparément. La mise à jour automatique vers les APK officielles est désactivée. Cette adaptation n’est pas une version officielle de Nuvio.

La base exacte est [NuvioTV d96970ca74498138ffcda781c07507071b1e6dbb](https://github.com/NuvioMedia/NuvioTV/tree/d96970ca74498138ffcda781c07507071b1e6dbb), version source `1.2.0-beta.9`. Le correctif ajoute le suffixe `-alkoscan-test.1`. Le fichier `sources.json` décrit les dix fichiers concernés et leurs empreintes ; `LICENSE` conserve la GPLv3 amont. Le reste des sources amont et les dépendances ne sont pas dupliqués ici.

## Réappliquer les sources

1. Télécharger l’archive du commit indiqué dans `sources.json`, puis l’extraire dans un nouveau dossier.
2. Depuis ce paquet, exécuter :

   ```powershell
   .\Reappliquer-TV.ps1 -SourceDirectory 'C:\chemin\NuvioTV-d96970ca74498138ffcda781c07507071b1e6dbb'
   ```

Le script vérifie toutes les empreintes des fichiers amont avant de copier `overlay/`. Il accepte également une arborescence à laquelle ce même correctif est déjà appliqué. Il refuse de remplacer un fichier différent. Le correctif unifié équivalent se trouve dans `patches/0001-alkoscan-full-tv.patch` ; dans un checkout du commit exact, il peut être inspecté avec `git apply --check` puis appliqué avec `git apply`.

## Compiler

Prévoir un JDK compatible avec Gradle 8.13 (JDK 21 utilisé pour les essais), le SDK Android 36 et les Build Tools demandés par Gradle. Les SDK, caches et clés de signature restent hors de ce paquet. La variante `fullDebug` utilise la configuration de signature Android `debug`, avec une clé de test locale ; elle ne nécessite pas la clé de publication officielle.

Depuis les sources amont adaptées :

```powershell
.\gradlew.bat :app:testFullDebugUnitTest --tests com.nuvio.tv.core.plugin.AlkoscanPluginProfileTest --tests com.nuvio.tv.core.plugin.PluginBinaryFetchTest
.\gradlew.bat :app:assembleFullDebug
```

Le test `AlkoscanPrivateCacheInstrumentedTest` utilise les vraies primitives Android de stockage atomique et nécessite un appareil ou émulateur : `:app:connectedFullDebugAndroidTest`. Les contrôles de connexion au compte, de synchronisation entre appareils et de lecture AllDebrid doivent également être réalisés sur les appareils. Ne pas confondre compilation réussie et validation de ces parcours.

## Connexion au compte Nuvio

Les sources publiques amont ne contiennent pas la configuration du client officiel. Une APK bâtie avec ces champs vides n’a pas de connexion officielle opérationnelle. Le workflow Nuvio les fournit dans des propriétés privées de build. L’adaptation `fullDebug` accepte les mêmes champs par variables d’environnement, sans les écrire dans le paquet :

| Variable | Rôle |
| --- | --- |
| `NUVIO_SUPABASE_URL` | URL du backend Nuvio autorisé |
| `NUVIO_SUPABASE_ANON_KEY` | Clé publique du client, fournie par le service ; jamais une clé administrateur |
| `NUVIO_SUPABASE_FALLBACK_URL` | Backend secondaire facultatif |

Pour ces trois valeurs, la priorité est : environnement du processus, propriété Gradle `-P`, `local.dev.properties`, puis `local.properties`. Préférer l’environnement pour éviter d’inscrire une valeur dans une ligne de commande. Les URL de validation web par défaut restent `https://nuvio.tv/link` et `https://nuvio.tv/tv-login`.

La configuration du client est intégrée au binaire lors du build, comme dans l’application amont. Elle n’est pas un jeton de connexion utilisateur. Aucun compte, mot de passe, jeton de session, clé AllDebrid réelle ou fichier de propriétés privé n’est livré ici. Après installation, la personne se connecte et valide elle-même la liaison sur la page officielle. Le fonctionnement du service officiel avec cette application expérimentale reste à confirmer par un essai réel ; aucune session utilisateur n’a été utilisée pour ces modifications.

Le mode serveur personnalisé de Nuvio est distinct : il découvre un serveur compatible auto-hébergé et refuse de traiter le serveur officiel comme un serveur personnalisé.

## Contrat local Alkoscan

- Le dépôt synchronisé conserve un fragment privé `#alkoscan=` suivi de l’encodage hexadécimal minuscule du JSON UTF-8. Il est retiré avant chaque téléchargement de manifeste ou de script. L’encodage n’est pas un chiffrement : l’adresse complète reste privée et contient la configuration d’accès.
- Le profil accepte uniquement la version 1 et les champs `version`, `indexPastes`, `pastes`, `preferences`, `allDebridApiKey`, `pasteApiKey`, `maxStreams`. Il est limité à 16 384 octets UTF-8. Les champs de session ou de PIN sont refusés.
- Pour le seul fournisseur dont l’identifiant de manifeste est exactement `alkoscan`, `ALKOSCAN_PROFILE` expose ce profil validé et `ALKOSCAN_CACHE.read()` / `write(texte)` donnent accès au cache privé de ce profil Nuvio et de cette empreinte de sources. Aucun chemin arbitraire du système n’est exposé au script. Le profil actif est capturé au début de la recherche.
- Le cache UTF-8 est écrit atomiquement, limité à 64 000 000 octets par empreinte. Les préférences de lecture et la clé AllDebrid ne changent pas cette empreinte ; les sources et l’accès Paste la changent. Le fournisseur JS commun gère sa validité de douze heures. Il n’y a pas de tâche Android de rafraîchissement périodique ni de quota total de nettoyage ajouté par ce correctif.
- Les réponses restent limitées à 1 Mio, sauf pour les destinations HTTPS exactes du service Paste, dans un contexte Alkoscan validé : `/raw/<id>` à 10 000 000 octets, `/api.php` à 64 000 000 octets d’enveloppe JSON. Le fournisseur JS vérifie ensuite la taille du contenu décodé. La destination finale après redirection est également contrôlée. Les autres fournisseurs et AllDebrid conservent 1 Mio.
- Les journaux du contexte Alkoscan n’exposent ni URL privée, corps de réponse ou arguments de console. Une réponse tronquée est refusée.
- La session de recherche des liens suit une empreinte du profil Alkoscan actif, même sans groupement par dépôt. Changer les préférences ou l’accès AllDebrid invalide donc les anciens résultats de lecture ; le catalogue conserve son empreinte distincte fondée sur les sources.

Le runtime conserve le contrat Nuvio `getStreams(tmdbId, mediaType, season, episode)` et sa limite de temps existante. Si la conversion native en TMDb échoue pour une affiche IMDb, seuls les identifiants stricts `tt…` de films et séries peuvent atteindre Alkoscan, avec un fournisseur JS activé et un profil valide dans son dépôt actif. Le fournisseur commun **0.1.1 ou ultérieur** effectue alors la correspondance publique Cinemeta, après vérification de l’identité et du type. La box transmet l’IMDb de base et conserve saison/épisode dans les arguments dédiés. Les autres plugins gardent leurs contrats existants ; le service TMDb général n’est pas modifié.

Ce correctif n’ajoute pas de point d’entrée pour des catalogues ou rangées d’accueil par Paste. Il attend le fournisseur JS commun et son manifeste statique ; aucun serveur dynamique Alkoscan n’est embarqué dans l’application.
