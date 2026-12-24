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
- Téléphone et Windows : compilation et empaquetage réussis dans le [run 51466316167](https://github.com/stalkodiques/alkovio/actions/runs/51466316167). Archives téléchargées conformes aux empreintes GitHub.
- APK téléphone : signature vérifiée, identifiant distinct `fr.alkoscan.nuviotest.mobile`, quatre architectures ARM/x86. La signature debug reste une signature de test.
- TV : cause de l’échec d’empaquetage identifiée dans la stacktrace (`OutOfMemoryError` dans Zipflinger). Le réglage séparé à 5 Gio de heap Gradle et un worker produit les cinq APK en local. L’APK universelle est signée, contient les quatre architectures et utilise `fr.alkoscan.nuviotest.tv` / « Nuvio Alkoscan Test TV ».

## Construction native

| Cible | État actuel |
| --- | --- |
| Android TV Full de test | 12 tests réussis ; APK universelle locale vérifiée, construction finale GitHub en cours. |
| Android téléphone Full de test | APK compilée et vérifiée ; 11 tests réussis. |
| Windows Desktop de test | Portable compilé ; 11 tests réussis. |

Une compilation et des tests unitaires réussis ne constituent pas une preuve d’installation ni de lecture sur un appareil réel.

La [construction finale avec le réglage mémoire TV](https://github.com/stalkodiques/alkovio/actions/runs/51473478942) doit réussir avant la publication groupée des trois applications. La publication ne reconstruit pas les binaires : elle vérifie les empreintes des artefacts et leurs provenances avant de les joindre à la prerelease.

## À vérifier sur les appareils

La connexion réelle au compte Nuvio, le partage du même profil entre les trois clients, le téléchargement d’un index réel, la restauration après fermeture, l’actualisation après douze heures et la lecture AllDebrid restent à valider sur la box, le téléphone et l’application Desktop adaptée. Les essais automatisés n’utilisent ni le compte Nuvio de l’utilisateur, ni sa clé AllDebrid, ni ses exports privés.

Le dépôt public contient les sources nécessaires à ces essais. Il ne faut pas installer son profil privé dans une version officielle qui n’a pas les adaptations de confidentialité et de cache. Voir README.md pour les limites du prototype (sources IMDb/TMDb, cinq versions maximum, rangées par Paste non intégrées).
