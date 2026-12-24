# Construction des trois clients Full sur GitHub Actions

Le workflow livré dans `.github/workflows/full-clients-test.yml` de ce paquet prépare trois runners `windows-latest` indépendants : TV, téléphone Android et Windows portable. Pour l’activer dans `stalkodiques/alkovio`, copier ce fichier dans **`.github/workflows/full-clients-test.yml` à la racine du dépôt** ; conserver le helper et les correctifs dans `nuvio-full-adaptations/`.

Il démarre manuellement dans Actions et sur les pushes qui modifient ses fichiers, les correctifs et provenances des clients, `Build-Test.ps1` ou les helpers de préparation. Un push sur le fournisseur JavaScript seul ne relance pas ces trois compilations. Les trois jobs continuent indépendamment si une cible échoue. Un nouveau push annule le build obsolète de la même branche. Le workflow demande seulement la lecture du dépôt ; il ne crée ni release, ni commit, ni installation sur les appareils.

| Cible | Java | SDK Android | Sortie attendue |
| --- | --- | --- | --- |
| TV | 21 | 36 / Build Tools 35 | `app/build/outputs/apk/full/debug/app-full-universal-debug.apk` |
| Téléphone | 25 | 37.1 / Build Tools 36 et 37 | `androidApp/build/outputs/apk/full/debug/androidApp-full-debug.apk` |
| Windows | 25 | 37.1 / Build Tools 36 et 37 | ZIP du dossier `composeApp/build/compose/binaries/main/app/AlkoscanNuvioTest` |

Les APK sont sélectionnés depuis `output-metadata.json`, avec contrôle de l’identifiant `fr.alkoscan.nuviotest.tv` ou `fr.alkoscan.nuviotest.mobile`. Le debug téléphone conserve explicitement son identifiant de test malgré la surcharge debug du projet amont. Pour Desktop, le ZIP contient uniquement le dossier portable et son lanceur `AlkoscanNuvioTest.exe`.

`Prepare-Full-CI.ps1` télécharge les commits officiels immuables et vérifie leurs SHA256. TV réutilise l’overlay et ses contrôles de fichiers. Mobile et Desktop vérifient le SHA256 du patch, exécutent `git apply --check`, l’appliquent, puis vérifient l’empreinte de chacun des fichiers déclarés dans leur provenance. Le `.gitattributes` du paquet utilise `* -text` pour préserver les octets exacts des fichiers versionnés ; l’application des patchs désactive aussi la conversion automatique CRLF de Git, pour conserver les empreintes sur Windows.

Le helper accepte `-ArchivePath` pour une préparation locale hors ligne avec l’archive exacte. Il exige un nouveau `-WorkDirectory`, ne remplace aucun dossier existant et transmet les JDK/SDK du runner à `Build-Test.ps1` sans copie ni junction. Les caches Gradle et données Android temporaires restent dans ce dossier. Les tests utilisent deux workers, 3 Gio de heap Gradle et 4 Gio de heap Kotlin. L’empaquetage TV utilise une invocation séparée à un worker et 5 Gio de heap Gradle : les cinq APK et leurs bibliothèques natives dépassaient la limite de 3 Gio dans Zipflinger. Les autres empaquetages conservent leurs limites. Aucun réglage système du PC utilisateur n’est modifié.

Desktop prépare le NuGet WebView2 1.0.4078.44 et vérifie son SHA512 officiel. Son archive contient un pointeur Git LFS pour libmpv : `Prepare-DesktopRuntime.ps1` télécharge uniquement cette DLL au commit épinglé, puis contrôle sa taille de 115 320 296 octets et son SHA256 avant de remplacer le pointeur. Le mode `-ValidateOnly` vérifie ce pointeur hors ligne. MSVC est fourni par le runner Windows et détecté par le script amont ; aucune installation interactive n’est lancée. `Build-Test.ps1` transmet ce SDK aux deux invocations Gradle, puis produit le dossier portable. Le paramètre de packaging Temurin 25 reprend celui du [CI officiel épinglé](https://github.com/NuvioMedia/NuvioDesktop/blob/1d282e566d35438e20906bf5e71ac8cabef03797/.github/workflows/desktop-release.yml#L470).

Le build découvre la configuration publique du client Nuvio en mémoire depuis sa documentation officielle. Aucun secret GitHub supplémentaire, profil privé, compte Nuvio, clé AllDebrid ou clé de signature personnelle n’est fourni au workflow. La configuration publique est intégrée aux binaires comme dans les clients habituels ; les sources générées ne sont pas téléversées.

Après réussite, les artefacts `alkovio-full-<cible>-test-app` contiennent les APK ou le ZIP. Les artefacts `alkovio-full-<cible>-test-reports` contiennent les rapports de tests HTML/XML disponibles et un reçu avec les commits et empreintes. Les rapports restent récupérables après échec des tests si la préparation a réussi. Rétention : sept jours. Aucun cache, keystore, propriété locale, log de compilation ou stockage personnel n’est inclus.

La diffusion durable des trois applications depuis un run réussi utilise un workflow distinct, décrit dans [CI-RELEASE.md](CI-RELEASE.md). Il vérifie les artefacts existants et publie une prerelease sans les reconstruire.

La signature debug des APK peut changer entre runners : elle n’est ni exportée ni conservée. Ces builds sont destinés aux essais ; une mise à jour régulière installable par-dessus demandera ultérieurement une signature stable gérée hors des sources.

La validation statique du workflow, de PowerShell et la préparation hors ligne des trois archives sont distinctes d’une compilation native réussie sur GitHub. Les essais réels de connexion, synchronisation entre appareils, restauration du cache et lecture AllDebrid restent nécessaires après téléchargement des applications.

Contrôles locaux terminés : `actionlint`, analyse syntaxique des quatre scripts et cinq blocs PowerShell, préparation hors ligne réussie des trois archives complètes, empreintes des fichiers appliqués vérifiées. Une fixture Git configurée avec `core.autocrlf=true` confirme que `.gitattributes` préserve les octets de six fichiers témoins après ajout dans l’index et checkout. Le pointeur LFS Desktop est validé hors ligne et son URL publique répond HTTP 200 à une requête HEAD ; la DLL sera téléchargée par le runner. Aucun de ces contrôles ne lance Gradle ou n’installe une application.
