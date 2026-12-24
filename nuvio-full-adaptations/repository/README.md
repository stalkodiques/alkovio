# Alkovio — prototype Alkoscan pour Nuvio

Alkovio rassemble le fournisseur JavaScript Alkoscan, son configurateur et les adaptations expérimentales **Full** des clients Nuvio. Le fournisseur recherche les sources depuis les affiches Nuvio et conserve un catalogue privé sur chaque appareil. Le PC n’a pas à servir les recherches de la box ou du téléphone quand les versions adaptées exécutent le plugin.

Les applications de test sont expérimentales et distinctes des versions officielles ou Play Store. Leur compilation et leurs tests ne valident pas encore la connexion réelle au compte, la synchronisation entre appareils ou la lecture. Le [rapport de validation](nuvio-full-adaptations/VALIDATION.md) décrit les contrôles terminés et ceux qui restent à faire.

## Contenu

| Dossier | Rôle | Exécution |
| --- | --- | --- |
| [nuvio-plugin](nuvio-plugin/README.md) | Fournisseur CommonJS et manifeste publics, sans profil personnel | Dans une application Full adaptée |
| [nuvio-addon](nuvio-addon/README.md) | Configurateur web ; ancien addon serveur conservé comme option distincte | Node.js 22 ou supérieur |
| [nuvio-full-adaptations](nuvio-full-adaptations/README.md) | Correctifs et sources nécessaires aux clients TV, Mobile et Windows | Compilations natives expérimentales |

## Télécharger et configurer

Les trois applications de test sont disponibles sur la page [Alkovio Test 0.1.1](https://github.com/stalkodiques/alkovio/releases/tag/alkovio-test-0.1.1) : Android TV, téléphone Android et Windows. Les 34 tests natifs ciblés sont réussis ; les essais de connexion, de synchronisation et de lecture restent à effectuer sur les appareils.

Le [manifeste public](https://raw.githubusercontent.com/stalkodiques/alkovio/main/nuvio-plugin/manifest.json) et le script `providers/alkoscan.js` sont publiés et ont été vérifiés via HTTP sans authentification. Cette adresse publique ne contient aucun accès personnel.

1. Télécharger l’application de test correspondant à chaque appareil depuis cette page : APK Android TV pour la box, APK Android téléphone, ou ZIP Windows. Sous Windows, extraire le ZIP puis ouvrir `AlkoscanNuvioTest/AlkoscanNuvioTest.exe`.
2. Pour les réglages, ouvrir le [dépôt Alkovio](https://github.com/stalkodiques/alkovio), choisir **Code → Download ZIP**, puis extraire les sources sur le PC. Installer **Node.js 22 ou supérieur**, puis lancer `Configurer-Alkovio.bat`. Sur les autres systèmes : `cd nuvio-addon`, puis `npm run configure`.
3. Dans le configurateur, enregistrer les index/Pastes en ligne, les préférences et la connexion AllDebrid. La clé AlkoPaste est facultative pour les sources publiques.
4. Ouvrir **Connexion → Profil du plugin autonome** : l’adresse publique du manifeste JavaScript est déjà remplie. Lier le compte Nuvio, choisir le profil destinataire et utiliser **Partager dans Nuvio**, ou copier le lien privé pour une installation manuelle dans les **Plugins** de l’application adaptée. Cette carte configure le fournisseur autonome ; la carte d’adresse du service correspond au mode serveur séparé.
5. Se connecter au même compte et au même profil dans chaque application adaptée pour récupérer les réglages synchronisés. Chaque appareil crée ensuite son propre cache à la première recherche.

Le PC sert temporairement à configurer et à partager le profil. Une fois le profil envoyé aux applications adaptées, le configurateur peut être fermé et le PC éteint : les autres appareils exécutent leurs recherches localement. Pour changer les réglages, relancer le configurateur, enregistrer puis partager le profil mis à jour. Aucune application Android de configuration ni édition des réglages privés depuis GitHub n’est fournie.

## Réglages privés et cache

Le lien privé contient un fragment `#alkoscan=…` : c’est le JSON de configuration encodé en hexadécimal, **sans chiffrement**. Il contient les accès AllDebrid/AlkoPaste et les préférences. Ne le publier ni dans GitHub, ni dans une issue ou capture. Les applications adaptées retirent ce fragment avant les téléchargements publics. Le profil est conservé dans le compte Nuvio choisi pour permettre la synchronisation ; le PIN du profil n’y est pas ajouté.

L’envoi ajoute ou met à jour une seule entrée du dépôt, en conservant les autres plugins. Un profil qui hérite des plugins du profil principal doit être configuré depuis ce dernier.

Le catalogue téléchargé reste dans le stockage privé de chaque appareil. Il est réutilisé douze heures ; la prochaine recherche après expiration tente une mise à jour et conserve l’ancienne copie complète en cas de panne. Il n’y a pas de tâche de rafraîchissement lorsque l’application est fermée. Internet reste nécessaire pour la synchronisation du compte, les Pastes, AllDebrid et les vidéos.

## Limites du prototype

- Recherche depuis un identifiant TMDb ou IMDb fourni par Nuvio ; correspondance IMDb par Cinemeta public sans clé TMDb. Les correspondances par titre et les autres identifiants ne sont pas ajoutés.
- Pas encore de rangées de catalogue par Paste dans le contrat des scripts JavaScript. Elles appartiennent à l’ancien addon serveur.
- Cinq déblocages AllDebrid au maximum par recherche ; Direct prend exactement le premier lien après filtrage et tri, sans essayer une autre version si ce lien échoue.
- 32 index, 128 Pastes distincts, 10 Mo de texte par Paste et cache privé limité à 64 Mo. Voir les limites précises dans le README du plugin.
- Versions natives expérimentales isolées des applications officielles : TV `fr.alkoscan.nuviotest.tv`, téléphone `fr.alkoscan.nuviotest.mobile`, Windows `AlkoscanNuvioTest`.

## Vérification

Les suites JavaScript utilisent Node.js 22 ou supérieur, sans dépendance npm pour le fournisseur ni l’addon :

```sh
cd nuvio-addon
npm test
cd ../nuvio-plugin
npm run build
npm test
```

Les tests du plugin emploient des VM, des profils fictifs et des réponses HTTP simulées ; ils couvrent le cache, les filtres, le déblocage, les shims URL et l’absence de clés dans les erreurs. Les tests de liaison Nuvio simulent le PIN et les mises à jour de la seule entrée concernée. Ils ne valident pas une authentification, une synchronisation ou une lecture sur un appareil réel.

Les instructions de compilation sont dans les README des adaptations. Les rapports de la dernière révision comptent 12 tests TV et 11 tests pour chacun des clients téléphone et Windows, soit 34 tests réussis. Les trois applications sont compilées, empaquetées et publiées ; leurs empreintes ont été vérifiées. Ces résultats ne remplacent pas les essais sur box, téléphone et PC. Le workflow Full clients construit les trois plateformes après modification de leurs sources et permet aussi un lancement manuel.

Les correctifs conservent leurs références aux commits amont et leurs licences dans les dossiers correspondants. Aucune clé de signature officielle, dépendance installée, configuration locale, session, export de Paste ou cache personnel n’est inclus.
