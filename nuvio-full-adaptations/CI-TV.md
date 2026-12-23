# Construction TV manuelle sur GitHub Actions

Le fichier `.github/workflows/full-tv-test.yml` de ce paquet prépare une construction Windows du client **Nuvio Alkoscan Test TV**. Il est livré comme source à examiner ; aucun dépôt distant ni exécution GitHub n’a été créé pour le valider.

Dans le futur dépôt `alkovio`, conserver les dossiers `nuvio-full-adaptations/` et `nuvio-plugin/` à la racine, puis copier le workflow livré dans **`.github/workflows/full-tv-test.yml` à la racine du dépôt**. GitHub ne découvre pas un workflow conservé seulement dans `nuvio-full-adaptations/.github/`. Le script `Prepare-TV-CI.ps1` et le sous-dossier `tv/` restent dans `nuvio-full-adaptations/`.

Le seul déclencheur est **Actions → Alkovio - Full TV test (manual) → Run workflow**. Le workflow demande uniquement la lecture du dépôt, ne publie pas de release et ne modifie aucun fichier distant. Les politiques Actions et les quotas du compte GitHub peuvent limiter l’exécution.

## Préparation et construction

Le runner `windows-latest` reçoit Java 21, Android SDK 36 et Build Tools 35. L’option manuelle facultative installe aussi NDK `29.0.14206865` et CMake `3.22.1` ; la configuration amont par défaut utilise les binaires Usenet précompilés dont Gradle vérifie les empreintes, et ne reconstruit pas ce moteur natif. Aucun outil, JDK, SDK ou cache n’est publié dans les artefacts.

`Prepare-TV-CI.ps1` télécharge uniquement l’archive HTTPS du commit officiel fixé dans `tv/sources.json`, vérifie son SHA256, vérifie le correctif avec `git apply --check`, puis applique l’overlay après contrôle des empreintes. Il transmet les outils déjà installés au runner par `-JavaDirectory` et `-AndroidSdkDirectory` de `Build-Test.ps1`. Le paramètre `ToolCache` désigne seulement un dossier temporaire pour les caches Gradle et les données Android de test. Aucune copie ni junction n’est créée pour les JDK/SDK. Aucun chemin propre au PC de développement n’est codé dans le workflow.

Le workflow appelle `Build-Test.ps1 -Target tv`, qui exécute les tests JVM Alkoscan et le test réseau binaire amont, puis construit `:app:assembleFullDebug`. Il conserve la découverte en mémoire de la configuration **publique** Nuvio depuis la [documentation officielle](https://nuvio.tv/docs/server-api). Aucune clé de compte, session Nuvio, clé AllDebrid, configuration personnelle ou clé de signature ne doit être ajoutée aux fichiers du dépôt ni aux inputs du workflow. Aucun secret GitHub supplémentaire n’est requis pour cette construction de test.

Si la documentation officielle ne fournit plus la configuration attendue, le build s’arrête ; il ne cherche pas dans les données personnelles ou dans une application installée. Les fichiers générés contenant la configuration du client ne sont pas téléversés comme sources ou rapports. La clé publique du client reste naturellement intégrée à l’APK, comme dans le build local.

## Résultats et limites

Après une construction réussie, télécharger l’artefact `alkovio-full-tv-test-apk`. Les rapports HTML/XML disponibles et un reçu contenant uniquement le commit et les empreintes sont conservés dans `alkovio-full-tv-test-reports`, y compris si un test échoue. La rétention demandée est de sept jours. Le workflow ne téléverse ni sources générées, ni propriétés locales, ni cache Gradle, ni stockage de l’application.

La signature debug est créée dans le stockage temporaire du runner et n’est pas conservée : deux exécutions peuvent produire des APK dont les signatures diffèrent. Une livraison destinée à des mises à jour régulières demandera une clé stable gérée hors des sources. L’identifiant isolé préserve l’installation officielle Nuvio.

Les tests Android instrumentés, la connexion au compte, la synchronisation avec les autres appareils et la lecture AllDebrid nécessitent toujours des essais sur appareil. Aucun compte personnel n’est utilisé par la CI. La validation statique de ce workflow ne constitue pas un build GitHub Actions réussi.

Contrôles locaux effectués : `actionlint 1.7.12`, analyse syntaxique du helper et des trois blocs PowerShell, puis préparation complète à partir de la copie locale de l’archive officielle. Cette préparation a vérifié le SHA256, le correctif, les empreintes des fichiers appliqués et la création du reçu de provenance. Une préparation complète réussie ne valide pas à elle seule la compilation ou les parcours sur appareil ; les résultats des exécutions CI sont suivis séparément.

Les versions majeures des actions suivent leurs documentations officielles : [checkout](https://github.com/actions/checkout), [setup-java](https://github.com/actions/setup-java), [setup-android](https://github.com/android-actions/setup-android) et [upload-artifact](https://github.com/actions/upload-artifact). Le commit Nuvio et l’empreinte de l’archive restent, eux, épinglés dans le manifeste de provenance.
