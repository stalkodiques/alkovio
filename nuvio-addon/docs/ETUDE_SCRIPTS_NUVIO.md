# Étude des scripts Nuvio pour Alkoscan

## Résultat

Un script JavaScript peut exécuter la recherche de sources sur l’appareil dans les éditions Nuvio qui possèdent le moteur de plugins. Toutefois, les éditions Android TV et Android Mobile du Play Store examinées désactivent ce moteur. Nuvio Desktop possède une implémentation locale.

La synchronisation des addons HTTP et celle des dépôts de plugins ne garantissent pas la synchronisation des réglages personnalisés d’un script. Les sources officielles conservent ces réglages localement ; le test TV vérifie explicitement leur exclusion de la synchronisation du profil.

Le portage intégral demandé — appareils autonomes, mêmes réglages synchronisés, catalogue par Paste et cache persistant de douze heures — ne peut donc pas être annoncé comme une simple conversion de notre addon en script. Une première preuve de fonctionnement locale nécessiterait au minimum des éditions Android Full compatibles et une solution distincte pour les réglages, le stockage et les catalogues.

Cette étude modifie uniquement la documentation. Aucun script n’a été installé, aucun compte lié ou modifié et aucune clé AllDebrid utilisée.

## Périmètre et références figées

L’utilisateur indique une box Android et un téléphone provenant du Play Store, ainsi que l’application Nuvio Desktop installée sur son PC. Les numéros exacts des versions installées n’ont pas été relevés. Les constats ci-dessous portent sur les sources officielles actuelles consultées le 23 décembre 2026 ; ils ne sont pas un test de ces trois binaires.

| Projet officiel | Branche par défaut | Commit consulté |
| --- | --- | --- |
| NuvioMedia/NuvioTV | dev | d96970ca74498138ffcda781c07507071b1e6dbb |
| NuvioMedia/NuvioMobile | cmp-rewrite | 333093ab112a1663b9f27f40d461ab78e023ff0e |
| NuvioMedia/NuvioDesktop | Dev | 1d282e566d35438e20906bf5e71ac8cabef03797 |

## Compatibilité des appareils

| Appareil et édition | Scripts locaux | Réglages du script | Limite pour notre objectif |
| --- | --- | --- | --- |
| Box Android TV, Play Store | Désactivés dans le flavor Play Store | Aucun moteur utilisable pour notre script | Un dépôt synchronisé ne peut pas activer un moteur absent de cette édition. |
| Téléphone Android, Play Store | Désactivés dans le flavor Play Store | Page de plugins vide dans cette édition | Même obstacle que sur la box. |
| Nuvio Desktop, sources examinées | QuickJS et getStreams présents | onSettings et SCRAPER_SETTINGS ; sauvegarde locale | Les réglages personnalisés du script ne sont pas automatiquement partagés avec les autres appareils. |
| Android Mobile Full | QuickJS et getStreams présents | onSettings, SCRAPER_SETTINGS, stockage local des choix | Changement d’édition nécessaire ; stockage du catalogue et partage des choix restent à valider. |
| Android TV Full | getStreams présent | Injection SCRAPER_SETTINGS présente ; formulaire JS équivalent non établi dans le runtime examiné | Cache, formulaire et cohérence avec Mobile/Desktop demandent une adaptation. |

Les éditions Android Full sont une option à examiner, pas une installation effectuée ni une recommandation de remplacer immédiatement les applications existantes.

Preuves Play Store : [gestionnaire TV inactif](https://github.com/NuvioMedia/NuvioTV/blob/d96970ca74498138ffcda781c07507071b1e6dbb/app/src/playstore/java/com/nuvio/tv/core/plugin/PluginManager.kt#L14), [flavors TV](https://github.com/NuvioMedia/NuvioTV/blob/d96970ca74498138ffcda781c07507071b1e6dbb/app/build.gradle.kts#L186), [gestionnaire Mobile inactif](https://github.com/NuvioMedia/NuvioMobile/blob/333093ab112a1663b9f27f40d461ab78e023ff0e/composeApp/src/androidPlaystore/kotlin/com/nuvio/app/features/plugins/PluginRepository.android.kt#L11).

Preuves des moteurs complets : [runtime TV](https://github.com/NuvioMedia/NuvioTV/blob/d96970ca74498138ffcda781c07507071b1e6dbb/app/src/full/java/com/nuvio/tv/core/plugin/PluginRuntime.kt#L137), [interfaces JS Mobile](https://github.com/NuvioMedia/NuvioMobile/blob/333093ab112a1663b9f27f40d461ab78e023ff0e/composeApp/src/fullCommonMain/kotlin/com/nuvio/app/features/plugins/runtime/js/JsBindings.kt#L31), [interfaces JS Desktop](https://github.com/NuvioMedia/NuvioDesktop/blob/1d282e566d35438e20906bf5e71ac8cabef03797/composeApp/src/fullCommonMain/kotlin/com/nuvio/app/features/plugins/runtime/js/JsBindings.kt#L29).

## Ce que signifie la synchronisation

Dans la version actuelle d’Alkoscan, les index, préférences et accès AllDebrid restent dans la configuration du service. Les appareils synchronisent la même adresse de manifeste puis interrogent ce même service. Le partage de cette adresse leur donne donc accès à la même configuration centrale. Il ne faut pas en déduire que Nuvio copie notre fichier de configuration dans chacun des appareils.

Pour les plugins JS, les exports examinés transmettent l’adresse du dépôt, son nom, son activation et son ordre ; la TV transmet aussi le type de dépôt. Le dictionnaire personnalisé d’un scraper est un autre élément.

- TV : le test officiel vérifie que scraper_settings reste local et que sa valeur distante n’est pas appliquée. [Test d’exclusion](https://github.com/NuvioMedia/NuvioTV/blob/d96970ca74498138ffcda781c07507071b1e6dbb/app/src/test/java/com/nuvio/tv/core/sync/ProfileSettingsPluginSyncTest.kt#L114), [synchronisation des dépôts](https://github.com/NuvioMedia/NuvioTV/blob/d96970ca74498138ffcda781c07507071b1e6dbb/app/src/main/java/com/nuvio/tv/core/sync/PluginSyncService.kt#L69).
- Mobile : les paramètres sont conservés dans les SharedPreferences de l’appareil, sous settings_<scraperId>. L’export du dépôt n’inclut pas ce dictionnaire. [Stockage local](https://github.com/NuvioMedia/NuvioMobile/blob/333093ab112a1663b9f27f40d461ab78e023ff0e/composeApp/src/androidFull/kotlin/com/nuvio/app/features/plugins/PluginPlatform.android.kt#L44), [export du dépôt](https://github.com/NuvioMedia/NuvioMobile/blob/333093ab112a1663b9f27f40d461ab78e023ff0e/composeApp/src/fullCommonMain/kotlin/com/nuvio/app/features/plugins/PluginRepository.kt#L519).
- Desktop : même séparation entre stockage local du dictionnaire et synchronisation des dépôts. [Stockage Desktop](https://github.com/NuvioMedia/NuvioDesktop/blob/1d282e566d35438e20906bf5e71ac8cabef03797/composeApp/src/desktopMain/kotlin/com/nuvio/app/features/plugins/PluginPlatform.desktop.kt#L34), [export des dépôts](https://github.com/NuvioMedia/NuvioDesktop/blob/1d282e566d35438e20906bf5e71ac8cabef03797/composeApp/src/fullCommonMain/kotlin/com/nuvio/app/features/plugins/PluginRepository.kt#L520).

Nuvio possède aussi un mécanisme distinct de synchronisation des accès à ses fournisseurs intégrés. Cela n’accorde pas à un script quelconque la lecture ou la synchronisation de sa propre clé AllDebrid. Aucun stockage de clés personnelles dans un dépôt GitHub public ne fait partie de la proposition.

## Catalogue, recherches et cache

Les points d’entrée de plugins examinés servent principalement getStreams : une œuvre ou un épisode identifié par TMDb donne une liste de sources. Mobile et Desktop ajoutent onSettings pour les formulaires. Aucun point d’entrée de catalogue offrant nos rangées par Paste n’a été établi dans ces interfaces officielles.

Les runtimes sont créés puis fermés pour chaque exécution. Une variable JavaScript globale ne constitue donc pas une copie conservée douze heures entre les recherches. Aucune API de stockage persistant généraliste pour le catalogue n’a été identifiée dans les ponts examinés. Les réglages persistants ne doivent pas être détournés pour y placer une bibliothèque entière.

L’exécution est bornée à soixante secondes dans les runtimes étudiés. La TV et le pont HTTP générique Desktop plafonnent les réponses à un Mio : un Paste compatible avec notre lecteur actuel, qui accepte jusqu’à dix Mo par source, n’est pas automatiquement téléchargeable par ces scripts. L’étude n’a pas téléchargé les Pastes personnels pour mesurer leurs tailles.

Enfin, un runtime exécuté à la demande ne fournit pas, à lui seul, un planificateur qui actualise le catalogue quand Nuvio est fermé. Un renouvellement lors de la prochaine utilisation après douze heures est différent d’une tâche de fond périodique.

Références : [limites et cycle de vie TV](https://github.com/NuvioMedia/NuvioTV/blob/d96970ca74498138ffcda781c07507071b1e6dbb/app/src/full/java/com/nuvio/tv/core/plugin/PluginRuntime.kt#L44), [cycle de vie Mobile](https://github.com/NuvioMedia/NuvioMobile/blob/333093ab112a1663b9f27f40d461ab78e023ff0e/composeApp/src/fullCommonMain/kotlin/com/nuvio/app/features/plugins/runtime/PluginRuntime.kt#L125), [limites HTTP Desktop](https://github.com/NuvioMedia/NuvioDesktop/blob/1d282e566d35438e20906bf5e71ac8cabef03797/composeApp/src/commonMain/kotlin/com/nuvio/app/features/addons/AddonPlatform.kt#L20), [runtime Desktop](https://github.com/NuvioMedia/NuvioDesktop/blob/1d282e566d35438e20906bf5e71ac8cabef03797/composeApp/src/fullCommonMain/kotlin/com/nuvio/app/features/plugins/runtime/PluginRuntime.kt#L41).

## AllDebrid

Les ponts HTTP des éditions complètes permettent des requêtes avec méthode, en-têtes et corps : l’appel de déblocage AllDebrid est techniquement exprimable. Cela suppose un accès personnel fourni au moteur, conservé de façon appropriée et renouvelable ; le flux de connexion par code de notre interface actuelle ne se transpose pas automatiquement dans chaque formulaire de script.

Une URL de type https://alldebrid.com/f/slug n’est pas une URL vidéo directe. Dans le code TV vérifié, les fournisseurs natifs enregistrés sont Torbox, Premiumize et Real-Debrid ; aucun résolveur AllDebrid n’a été établi. La conversion d’un résultat JS reprend son URL sans ajouter de résolution AllDebrid. Il ne faut donc pas retourner ce type de lien en supposant que le compte Nuvio le débloquera automatiquement.

Références : [registre TV des fournisseurs](https://github.com/NuvioMedia/NuvioTV/blob/d96970ca74498138ffcda781c07507071b1e6dbb/app/src/main/java/com/nuvio/tv/core/debrid/DebridProvider.kt#L31), [résolution native TV](https://github.com/NuvioMedia/NuvioTV/blob/d96970ca74498138ffcda781c07507071b1e6dbb/app/src/main/java/com/nuvio/tv/core/debrid/DirectDebridResolver.kt#L125), [conversion d’un résultat JS](https://github.com/NuvioMedia/NuvioTV/blob/d96970ca74498138ffcda781c07507071b1e6dbb/app/src/main/java/com/nuvio/tv/domain/model/Plugin.kt#L317).

## Voies possibles

| Voie | Atout | Travail restant |
| --- | --- | --- |
| Script seul sur les applications Play Store actuelles | Aucun remplacement d’application | Bloqué par l’absence de moteur de plugins. |
| Script sur Android Full et Desktop compatible | Recherche de sources exécutée localement ; code distribuable par un dépôt statique | Configuration TV, accès AllDebrid, synchronisation des réglages, gros Pastes, stockage persistant et catalogues à traiter. |
| Application compagnon locale sur Android et composant local sur PC | Possibilité de conserver le moteur de catalogue et de répondre localement au protocole addon, tout en gardant Nuvio du Play Store | Développement et installation de ces composants ; démarrage à l’usage ; transfert ou synchronisation privée des réglages à définir. La seule synchronisation du manifeste ne transfère pas les données locales. |
| Service actuel partagé | Catalogues, cache et réglages centraux déjà disponibles sur les trois appareils | Un appareil hébergeant le service doit être joignable quand Nuvio lui demande des ressources. |

La première décision utile est de conserver les éditions Play Store ou d’accepter d’examiner les éditions officielles Full. En cas d’accord pour Full, un prototype limité à une petite source publique, une recherche TMDb et un déblocage fictif permettrait de vérifier le contrat commun avant toute migration. Il ne devrait pas être présenté comme un remplacement complet tant que les exigences de cache et de synchronisation ne sont pas validées.

## Validation de l’étude

Lecture de sources officielles et comparaison des trois plateformes, avec références figées par commit. Le gestionnaire Play Store TV, celui de Mobile et le test TV excluant scraper_settings ont également été relus directement pour confirmer les points décisifs.

Aucun test de lecture sur les appareils de l’utilisateur, aucune installation Full, aucun prototype JS distribué et aucun appel AllDebrid réel. Aucun changement de version de l’addon ni nouvelle archive d’exécution : cette livraison est un document d’étude. Une copie identique est reportée dans le dossier de développement Alkoscan 1.3.3.
