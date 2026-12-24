# État des vérifications — Alkovio Test 0.1.1

## Terminé

- Addon et configurateur : **237 tests Node réussis**, avec réponses réseau et comptes simulés ; le test DPAPI Windows utilise uniquement des identifiants fictifs.
- Fournisseur JavaScript regroupé : **30 tests réussis**, dont la conversion IMDb par Cinemeta sans clé TMDb. Le profil synchronisé est testé avec trois caches indépendants simulés. Les shims URL et CryptoJS Nuvio sont pris en compte ; ces résultats ne constituent pas une exécution dans une APK.
- Interface dans Chrome isolé : liaison par code simulée, copie du profil privé, PIN invalide puis valide, ajout et mise à jour sans doublon, autres plugins conservés, absence de clé dans l’état public, absence de débordement mobile et d’erreur JavaScript.
- Correctifs TV, Mobile et Desktop : application des patchs vérifiée sur les versions épinglées des sources officielles. La copie TV est également testée pour sa réapplication idempotente.
- Outils portables de compilation préparés : JDK 21/25, SDK Android 36/37.1 et SDK WebView2 1.0.4078.44 ; aucune modification des variables système.
- Publication dans le dépôt public [stalkodiques/alkovio](https://github.com/stalkodiques/alkovio). Le manifeste et le fournisseur JavaScript répondent HTTP 200 sans authentification et correspondent octet pour octet aux fichiers testés.
- [Vérifications GitHub avec Node.js 22 et 24](https://github.com/stalkodiques/alkovio/actions/runs/51466316097) réussies, avec reconstruction du fournisseur et contrôle de sa concordance avec les sources.
- Rapports XML de la dernière révision téléchargés et vérifiés : **12 tests TV, 11 téléphone et 11 Windows**, sans échec, erreur ni test ignoré. Ils couvrent notamment les profils, les caches et la confidentialité des identifiants de résultats.
- TV, téléphone et Windows : compilation et empaquetage réussis dans le [run final 51473478942](https://github.com/stalkodiques/alkovio/actions/runs/51473478942), au commit `37946b6a762b1b90be1cbb1738cfca1c380bec92`. Les six archives d’applications et de rapports téléchargées correspondent aux empreintes GitHub.
- APK TV et téléphone : signatures vérifiées, identifiants distincts `fr.alkoscan.nuviotest.tv` et `fr.alkoscan.nuviotest.mobile`, quatre architectures ARM/x86, Android 7 minimum. Les signatures debug restent des signatures de test.
- Windows : lanceur PE, classe du dernier correctif de cache et bibliothèques nécessaires présents. La DLL libmpv embarquée fait 115 320 296 octets et correspond au SHA256 amont épinglé.
- TV : l’erreur d’empaquetage (`OutOfMemoryError` dans Zipflinger) est corrigée par une invocation séparée à 5 Gio de heap Gradle et un worker. Les cinq APK sont produits en local et l’APK universelle est également produite par le build GitHub final.
- Publication : **9 tests du helper réussis**, workflow validé par `actionlint`, puis [publication GitHub réussie](https://github.com/stalkodiques/alkovio/actions/runs/51476813454). Les trois binaires de la [prerelease Alkovio Test 0.1.1](https://github.com/stalkodiques/alkovio/releases/tag/alkovio-test-0.1.1) ont les mêmes SHA256 que les fichiers locaux vérifiés.

## Construction native

| Cible | État actuel |
| --- | --- |
| Android TV Full de test | APK universelle publiée et vérifiée ; 12 tests réussis. |
| Android téléphone Full de test | APK publiée et vérifiée ; 11 tests réussis. |
| Windows Desktop de test | Portable publié et vérifié ; 11 tests réussis. |

Une compilation et des tests unitaires réussis ne constituent pas une preuve d’installation ni de lecture sur un appareil réel.

La publication conserve les octets et les signatures des binaires construits : elle vérifie les empreintes des artefacts et leurs provenances avant de les joindre à la prerelease. Les téléchargements incluent `SHA256SUMS.txt`.

## À vérifier sur les appareils

La connexion réelle au compte Nuvio, le partage du même profil entre les trois clients, le téléchargement d’un index réel, la restauration après fermeture, l’actualisation après douze heures et la lecture AllDebrid restent à valider sur la box, le téléphone et l’application Desktop adaptée. Les essais automatisés n’utilisent ni le compte Nuvio de l’utilisateur, ni sa clé AllDebrid, ni ses exports privés.

Le dépôt public contient les sources nécessaires à ces essais. Il ne faut pas installer son profil privé dans une version officielle qui n’a pas les adaptations de confidentialité et de cache. Voir README.md pour les limites du prototype (sources IMDb/TMDb, cinq versions maximum, rangées par Paste non intégrées).
