Adaptation expérimentale Windows de NuvioDesktop pour Alkoscan. Sources officielles : [NuvioDesktop, commit 1d282e56](https://github.com/NuvioMedia/NuvioDesktop/tree/1d282e566d35438e20906bf5e71ac8cabef03797). Licence amont GPL v3 reproduite dans `LICENSE.upstream`. Le fichier `provenance.json` répertorie les fichiers corrigés et leurs empreintes.

Le patch s’applique à cette révision exacte avec `git apply --check alkoscan-test.patch`, puis `git apply alkoscan-test.patch`, depuis la racine des sources amont. Il contient les correctifs, sans dépendances, sorties de compilation, clé réelle ni données personnelles. Le paquet expérimental visé est le dossier portable Windows créé par `createDistributable` ; les paquets macOS, Linux et MSI ne sont pas validés par cette livraison.

Le nom du paquet est `AlkoscanNuvioTest` et la fenêtre porte le titre « Nuvio Alkoscan Test ». Les réglages sont conservés dans `%APPDATA%/AlkoscanNuvioTest`, les caches dans `%LOCALAPPDATA%/AlkoscanNuvioTest`. Les données WebView2, les icônes et les raccourcis utilisent aussi le nom distinct. Les mises à jour officielles sont désactivées. Aucun fichier Nuvio officiel n’est importé.

Le contrat de profil privé `#alkoscan=<JSON UTF-8 hexadécimal>`, version 1, et les interfaces `ALKOSCAN_PROFILE` / `ALKOSCAN_CACHE.read()/write(texte)` sont identiques à Mobile. Le fragment complet est synchronisé dans le compte Nuvio et supprimé des requêtes vers GitHub. Ce codage n’est pas un chiffrement : ne pas publier l’adresse configurée.

Le cache de catalogue est séparé par compte, profil et dépôt, limité à 64 000 000 octets UTF-8. L’écriture utilise une substitution atomique du fichier ; une écriture annulée ou trop grande préserve le dernier fichier complet. Le script contrôle ses empreintes de sources/réglages et son délai de 12 heures à la prochaine recherche. Aucune tâche ne s’exécute après fermeture de l’application. Les plafonds réseau étendus concernent uniquement le provider Alkoscan et les endpoints du domaine Paste exact.

Les caches mémoire de liens des écrans et du lecteur utilisent une empreinte opaque du profil privé, du compte et du profil Nuvio capturés avant la recherche. Changer les préférences ou l’accès AllDebrid empêche de réutiliser les anciens liens. Les identifiants de groupe masquent aussi les fragments Alkoscan malformés. Le cache de catalogue reste indépendant de ces identités de flux, et les autres fournisseurs conservent leurs clés habituelles en l’absence d’Alkoscan.

Prérequis de compilation Windows : JDK 25, Android SDK attendu par le projet KMP, MSVC C++ avec `vcvars64.bat` (détection `vswhere` existante), WebView2 SDK. La révision amont épingle `Microsoft.Web.WebView2` 1.0.4078.44 ; son NuGet peut être extrait dans un cache sans installation système. L’archive amont contient un pointeur Git LFS pour libmpv : `Prepare-DesktopRuntime.ps1` matérialise cette DLL au commit épinglé après vérification de sa taille et de son SHA256. La DLL du moteur est déjà incluse dans l’archive. Ces dépendances ne sont pas recopiées dans ce paquet de correctifs.

```powershell
.\gradlew.bat :composeApp:desktopTest --tests 'com.nuvio.app.features.plugins.Alkoscan*' '-Pnuvio.webview2.dir=C:/chemin/cache/webview2'
.\gradlew.bat :composeApp:createDistributable '-Pnuvio.webview2.dir=C:/chemin/cache/webview2' -Pcompose.desktop.packaging.checkJdkVendor=false
```

Le système de build appelle `vcvars` dans un processus enfant et ne change pas la configuration du système. La configuration publique du serveur Nuvio est fournie au processus de compilation, sans clé personnelle versionnée. La présence de ces sources ne prouve pas une exécution réelle sur le PC : consulter le rapport commun pour les tests effectivement réussis et les limitations.
