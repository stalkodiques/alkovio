# Nuvio Alkoscan Test — adaptations Full expérimentales

Ces sources préparent trois applications distinctes : Android TV, Android téléphone et Windows Desktop. Elles exécutent le fournisseur JavaScript `../nuvio-plugin` sur chaque appareil et conservent son catalogue dans le stockage privé de cet appareil. Le PC n’a pas à rester allumé pour servir les autres appareils.

Il s’agit de modifications expérimentales des clients Nuvio, pas d’une fonction offerte par les éditions Play Store. L’autorisation de préparer ces versions ne vaut pas validation sur une box ou un téléphone : voir `VALIDATION.md` pour les contrôles effectivement terminés.

## Réglages communs et cache local

Le configurateur `../nuvio-addon` possède une carte **Connexion → Profil du plugin autonome**. Après avoir enregistré les sources et lié AllDebrid, renseigner l’adresse HTTPS publique du `manifest.json` du **plugin JavaScript**, puis copier son lien privé ou utiliser **Partager dans Nuvio**. Les deux modes concernent le plugin autonome ; l’ancien manifeste de l’addon serveur reste un mécanisme distinct.

Le profil privé est placé dans le fragment `#alkoscan=…` de l’adresse du dépôt. Ce fragment contient les accès AllDebrid/AlkoPaste et les préférences ; son encodage hexadécimal **ne le chiffre pas**. Il est enregistré dans le profil du compte Nuvio choisi pour permettre sa synchronisation. Ne jamais publier ce lien, une configuration réelle ou un cache dans GitHub. Les applications adaptées retirent le fragment avant de télécharger le manifeste et le script publics, et masquent ce fragment dans leurs messages.

L’envoi met à jour uniquement l’entrée de ce dépôt, sans remplacer la liste des autres plugins. Un profil qui hérite des plugins du profil principal doit être configuré depuis ce dernier. Le PIN d’un profil protégé est vérifié lors de l’envoi ; il ne fait pas partie du profil exporté.

Chaque appareil télécharge ses propres index/Pastes à la première recherche. La copie est réutilisée douze heures ; la prochaine recherche après expiration tente une mise à jour. Une panne conserve la dernière copie complète. Il n’y a pas de tâche de téléchargement lorsque l’application est fermée. Internet reste nécessaire pour les Pastes, la synchronisation du compte, AllDebrid et les vidéos ; aucun serveur Alkoscan permanent n’est nécessaire.

Le prototype fournit des **sources depuis les affiches Nuvio avec identifiant TMDb ou IMDb**. Les identifiants IMDb sont rapprochés de TMDb à partir des métadonnées publiques de Cinemeta, sans clé TMDb. Il n’ajoute pas encore les rangées de catalogue par Paste de l’addon serveur. Il limite les déblocages à cinq versions par recherche ; Direct prend exactement le premier lien après filtrage/tri, sans repli. Voir les limites détaillées dans `../nuvio-plugin/README.md`.

## Isolation des applications de test

| Cible | Application de test | Stockage |
| --- | --- | --- |
| Box Android TV | `fr.alkoscan.nuviotest.tv` | privé à cette application |
| Téléphone Android | `fr.alkoscan.nuviotest.mobile` | privé à cette application |
| Windows | `AlkoscanNuvioTest` | dossier distinct des données de Nuvio |

Ces identités permettent d’installer les tests à côté des applications existantes. Les mises à jour automatiques vers les applications officielles sont désactivées. Les réglages du compte devront être récupérés après connexion au même compte et au même profil Nuvio. Aucune donnée privée de l’application déjà installée n’est copiée par les outils de préparation.

## Sources épinglées

| Cible | Source amont | Commit |
| --- | --- | --- |
| TV | [NuvioMedia/NuvioTV](https://github.com/NuvioMedia/NuvioTV) | `d96970ca74498138ffcda781c07507071b1e6dbb` |
| Mobile | [NuvioMedia/NuvioMobile](https://github.com/NuvioMedia/NuvioMobile) | `333093ab112a1663b9f27f40d461ab78e023ff0e` |
| Desktop | [NuvioMedia/NuvioDesktop](https://github.com/NuvioMedia/NuvioDesktop) | `1d282e566d35438e20906bf5e71ac8cabef03797` |

Chaque sous-dossier contient le correctif, la licence amont et les empreintes des fichiers. Les instructions propres à la cible expliquent comment appliquer le correctif au commit exact. Le paquet conserve les sources de nos changements ; il ne contient ni SDK, ni dépendances installées, ni cache de construction, ni données personnelles, ni clé de signature.

## Construire sous Windows

Préparer les sources épinglées et appliquer les correctifs **avant** de lancer la construction. JDK 21 est nécessaire à TV ; JDK 25 à Mobile/Desktop. Dans un cache de compilation séparé, placer `jdk-21`, `jdk-25`, `android-sdk` avec Android 36 et 37.1, Build Tools 35/36/37, NDK 29.0.14206865 et CMake 3.22.1. Gradle télécharge les dépendances amont. Pour Desktop, les Build Tools C++ Visual Studio sont également nécessaires.

Sur un PC de 16 Go, lancer les trois commandes successivement. Le compilateur Kotlin reçoit 4 Go par défaut (`-KotlinHeapMiB` permet de l’ajuster) ; l’empaquetage TV dispose séparément de 5 Go de heap Gradle et d’un seul worker. Plusieurs compilations simultanées peuvent saturer la mémoire. Des installations Java/Android existantes peuvent être fournies avec `-JavaDirectory` et `-AndroidSdkDirectory`, sans créer de liens de dossiers.

```powershell
./Prepare-WebView2.ps1 -ToolCache 'D:/cache/nuvio-full'
./Build-Test.ps1 -Target tv -SourceDirectory 'D:/sources/NuvioTV' -ToolCache 'D:/cache/nuvio-full'
./Build-Test.ps1 -Target mobile -SourceDirectory 'D:/sources/NuvioMobile' -ToolCache 'D:/cache/nuvio-full'
./Build-Test.ps1 -Target desktop -SourceDirectory 'D:/sources/NuvioDesktop' -ToolCache 'D:/cache/nuvio-full'
```

Les outils ne modifient pas les variables d’environnement système. `Build-Test.ps1` récupère la configuration **publique** de connexion depuis la [documentation officielle Nuvio](https://nuvio.tv/docs/server-api), la garde dans l’environnement du processus et restaure cet environnement à la fin. Il n’utilise aucun compte personnel pour compiler. En cas de changement du document officiel, la découverte s’arrête avec une erreur générique. Il est également possible de fournir les variables `NUVIO_SUPABASE_URL` et `NUVIO_SUPABASE_ANON_KEY` au processus depuis une configuration privée adaptée.

Les APK utilisent une signature Android de test générée localement. Conserver cette clé hors des sources et du paquet dev si l’on veut produire de futures mises à jour compatibles. Aucun certificat de signature officiel Nuvio n’est inclus.

Le service de compte utilise la configuration publique officielle ; la connexion et les essais de synchronisation nécessitent ensuite l’action du titulaire du compte. Les fonctionnalités annexes dont l’amont attend des clés privées de compilation ne sont pas toutes configurées. Mobile/Desktop permettent notamment de renseigner sa propre clé TMDb dans leurs réglages si nécessaire.

## Dépôt statique

Publier seulement les fichiers publics de `../nuvio-plugin` dans un dépôt choisi par le propriétaire. L’adresse peut être celle de GitHub Raw ou d’un site statique HTTPS. Aucune clé personnelle n’est nécessaire au dépôt. Le lien du dépôt ne doit pas être inventé avant publication : son accès public et celui de `providers/alkoscan.js` doivent être vérifiés avant de partager un profil aux appareils.
