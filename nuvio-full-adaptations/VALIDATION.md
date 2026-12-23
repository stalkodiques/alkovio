# État des vérifications — Alkovio Test 0.1.0

## Terminé

- Addon et configurateur : **237 tests Node réussis**, avec réponses réseau et comptes simulés ; le test DPAPI Windows utilise uniquement des identifiants fictifs.
- Fournisseur JavaScript regroupé : **25 tests réussis**. Le profil synchronisé est testé avec trois caches indépendants simulés. Les shims URL et CryptoJS Nuvio sont pris en compte ; aucun moteur APK réel n’est simulé par ces résultats.
- Interface dans Chrome isolé : liaison par code simulée, copie du profil privé, PIN invalide puis valide, ajout et mise à jour sans doublon, autres plugins conservés, absence de clé dans l’état public, absence de débordement mobile et d’erreur JavaScript.
- Correctifs TV, Mobile et Desktop : application des patchs vérifiée sur les versions épinglées des sources officielles. La copie TV est également testée pour sa réapplication idempotente.
- Outils portables de compilation préparés : JDK 21/25, SDK Android 36/37.1 et SDK WebView2 1.0.4078.44 ; aucune modification des variables système.
- Publication dans le dépôt public [stalkodiques/alkovio](https://github.com/stalkodiques/alkovio). Le manifeste et le fournisseur JavaScript répondent HTTP 200 sans authentification et correspondent octet pour octet aux fichiers testés.
- [Vérifications GitHub avec Node.js 22 et 24](https://github.com/stalkodiques/alkovio/actions/runs/51457234493) réussies, avec reconstruction du fournisseur et contrôle de sa concordance avec les sources.

## Construction native

| Cible | État actuel |
| --- | --- |
| Android TV Full de test | Compilation et tests Gradle en cours. Aucun APK validé livré à ce stade. |
| Android téléphone Full de test | Première compilation interrompue avec la compilation TV pour éviter de saturer la mémoire du PC. Reprise séquentielle ou via CI prévue ; aucun APK validé livré à ce stade. |
| Windows Desktop de test | Sources préparées ; construction complète en attente. |

Les erreurs de construction et les éventuelles corrections seront reportées ici avant une livraison de binaires. Une vérification de patch n’est pas une preuve de compilation Kotlin ni d’installation réussie.

## À vérifier sur les appareils

La connexion réelle au compte Nuvio, le partage du même profil entre les trois clients, le téléchargement d’un index réel, la restauration après fermeture, l’actualisation après douze heures et la lecture AllDebrid restent à valider sur la box, le téléphone et l’application Desktop adaptée. Les essais automatisés n’utilisent ni le compte Nuvio de l’utilisateur, ni sa clé AllDebrid, ni ses exports privés.

Le dépôt public contient les sources nécessaires à ces essais. Il ne faut pas installer son profil privé dans une version officielle qui n’a pas les adaptations de confidentialité et de cache. Voir README.md pour les limites du prototype (sources TMDb, cinq versions maximum, rangées par Paste non intégrées).
