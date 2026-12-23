Adaptation expérimentale de NuvioMobile pour Alkoscan. Sources officielles : [NuvioMobile, commit 333093ab](https://github.com/NuvioMedia/NuvioMobile/tree/333093ab112a1663b9f27f40d461ab78e023ff0e). Licence amont GPL v3 reproduite dans `LICENSE.upstream`. Le fichier `provenance.json` répertorie chaque fichier corrigé et son empreinte.

Le patch s’applique à cette révision exacte avec `git apply --check alkoscan-test.patch`, puis `git apply alkoscan-test.patch`, depuis la racine des sources amont. Il ne contient aucune clé réelle, aucun profil utilisateur, aucune dépendance ou sortie de compilation.

L’application Full porte l’identifiant `fr.alkoscan.nuviotest.mobile`, le nom « Nuvio Alkoscan Test » et le suffixe de version `-alkoscan-test.1`. Elle utilise son espace Android privé et désactive les mises à jour officielles. L’installation automatique et la migration de données depuis Nuvio officiel ne font pas partie de cette adaptation. Android 7.0 / API 24 minimum, comme la révision amont.

Le dépôt peut être ajouté avec le fragment privé `#alkoscan=<JSON UTF-8 encodé en hexadécimal>`, version 1, limité à 16 384 octets. L’adresse complète est conservée dans la synchronisation des plugins du compte Nuvio ; seul le fragment est retiré des requêtes HTTP vers le dépôt et les scripts. L’encodage hexadécimal ne chiffre pas les accès inclus : cette adresse reste privée et ne doit pas être publiée sur GitHub.

Le provider `alkoscan` reçoit `globalThis.ALKOSCAN_PROFILE` et `globalThis.ALKOSCAN_CACHE.read()/write(texte)`. Le cache natif est propre au compte, au profil et au dépôt, borné à 64 000 000 octets UTF-8 et remplacé atomiquement. Les opérations interrompues ne remplacent pas le dernier cache complet. Les changements de compte ou de profil annulent les opérations en cours. Les contrôles de source et les 12 heures de validité sont gérés par le script Alkoscan ; l’application fermée ne lance pas de mise à jour programmée.

Les caches mémoire de liens du client prennent aussi en compte une empreinte opaque du profil privé et le profil Nuvio capturé avant la recherche. Un changement de préférences, d’accès AllDebrid ou de compte invalide ces résultats, y compris dans les panneaux du lecteur. Les identifiants de groupe ne contiennent jamais le fragment Alkoscan, même si ce fragment est malformé. Cette invalidation conserve le namespace du catalogue Paste et sa durée de 12 heures. Les clés des autres fournisseurs restent inchangées en l’absence d’Alkoscan.

Les plafonds réseau supplémentaires sont réservés au contexte Alkoscan : 10 000 000 octets pour les pastes bruts HTTPS sur le domaine exact, 64 000 000 pour leur enveloppe JSON `api.php`. Les autres requêtes gardent la limite normale de 1 Mio. Les URLs privées et les arguments des logs du provider ne sont pas affichés.

Depuis un environnement JDK 25 / Android SDK correspondant aux versions amont (compileSdk 37, minor 1), les tâches ciblées sont :

```powershell
.\gradlew.bat :composeApp:testAndroidHostTest -Pnuvio.android.distribution=full --tests 'com.nuvio.app.features.plugins.Alkoscan*'
.\gradlew.bat :androidApp:assembleFullDebug -Pnuvio.android.distribution=full
```

La configuration publique Nuvio doit être fournie au processus de compilation pour la connexion officielle. Le projet expose aussi la connexion à un serveur personnalisé et un champ TMDb dans les réglages. Aucune clé utilisateur ni donnée d’une application installée n’est lue par ces correctifs. Les résultats des compilations et tests sont consignés dans le rapport de livraison commun ; la présence du patch seule ne garantit pas la validation d’un APK.
