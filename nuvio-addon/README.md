# Alkoscan Pastes — addon Nuvio 1.3.0

L’addon utilise vos Pastes comme catalogues et sources de lecture dans Nuvio. Il conserve désormais une copie du catalogue sur disque et l’actualise toutes les douze heures en arrière-plan. L’interface Liquid Glass propose les connexions par code AllDebrid et Nuvio, une ligne par Paste et des repères colorés par résolution.

## Configurer les versions Full autonomes expérimentales

Cette livraison ajoute un configurateur pour le prototype `../nuvio-plugin`, destiné aux **applications Nuvio Alkoscan Test adaptées**. Dans **Connexion → Profil du plugin autonome**, renseignez l’adresse HTTPS du dépôt public du plugin, puis **Copier le lien privé** ou **Partager dans Nuvio**. Enregistrez d’abord vos index, accès AllDebrid et préférences. L’envoi utilise les valeurs enregistrées et conserve les autres plugins du compte. Chaque appareil adapté conserve ensuite son propre catalogue : vous pouvez fermer le service sur le PC après configuration.

Le lien privé contient les accès et préférences dans son fragment, sous une forme encodée, sans chiffrement. Il est stocké dans le profil du compte Nuvio et ne doit pas être publié. Les clients adaptés retirent le fragment avant de télécharger les fichiers publics. Le compte Nuvio et le PIN d’un profil protégé restent nécessaires à l’envoi ; la copie manuelle permet une installation dans les réglages des **plugins JavaScript** de chaque version adaptée.

Le prototype fournit des sources depuis les affiches avec identifiant TMDb ou IMDb (conversion publique Cinemeta sans clé TMDb), au maximum cinq versions et un cache réutilisé douze heures puis actualisé à la prochaine recherche. Il ne propose pas encore les rangées par Paste. Les détails, sources et contrôles natifs se trouvent dans `../nuvio-full-adaptations/README.md` et `../nuvio-plugin/README.md`. Les instructions suivantes concernent l’addon serveur existant, dont le PC hôte doit rester accessible.

## Démarrer et régler l’addon

1. Installez Node.js 22 ou supérieur si nécessaire. Aucune commande npm install n’est requise : le service utilise uniquement Node.js.
2. Lancez Configurer-Addon-Nuvio.bat ou Lancer-Addon-Nuvio.bat. Une page de réglages s’ouvre dans votre navigateur. Laissez la fenêtre du service ouverte.
3. Dans Sources, renseignez les codes ou URLs de vos index Alkoscan, un par ligne, ou vos Pastes individuels. Cliquez sur Enregistrer les réglages. La clé AlkoPaste est facultative pour les Pastes et index accessibles sans connexion.
4. Dans Connexion, cliquez sur Connecter AllDebrid. Un code s’affiche. Ouvrez la page AllDebrid proposée, vérifiez le code, puis validez avec votre compte. Le retour dans les réglages confirme la connexion automatiquement. Le code expire au bout de dix minutes ; vous pouvez annuler et en demander un nouveau.
5. Choisissez vos préférences puis enregistrez-les. Elles sont appliquées au service sans redémarrage manuel.
6. Dans Connexion, choisissez l’adresse du même réseau que votre lecteur. Deux méthodes d’installation sont disponibles : connecter votre compte Nuvio par code puis envoyer l’addon au profil choisi, ou copier le manifeste et l’ajouter dans les Addons de Nuvio.

La fenêtre de réglages reste disponible sur le PC hôte. Elle écoute uniquement sur 127.0.0.1, port 7834 par défaut, avec une adresse privée générée au lancement. Le service utilisé par Nuvio écoute par défaut sur le port 7833. Si le navigateur ne s’ouvre pas, copiez l’adresse Réglages Alkoscan affichée dans la console. Lancer à nouveau un des fichiers .bat rouvre la page du service déjà lancé pour cette installation.

Les pastes du site AlkoPaste et l’application Alkoscan sont deux éléments distincts. L’addon n’a pas besoin d’une « clé Alkoscan ».

| Connexion | Obligatoire ? | Utilité |
| --- | --- | --- |
| AlkoPaste | Non | Sans clé : lecture des contenus bruts accessibles sans connexion. Avec clé : lecture API des Pastes autorisés à votre compte. |
| AllDebrid | Oui, pour lire les vidéos | Connexion par code recommandée ; une saisie manuelle de clé reste disponible dans la section repliée prévue à cet effet. |
| TMDb | Non | Affiches et résumés des catalogues Alkoscan. Les identifiants IMDb fonctionnent aussi sans cette clé via Cinemeta. |
| Compte Nuvio | Non | Envoi du manifeste dans un profil du compte ; la copie manuelle fonctionne sans liaison au compte. |

Un index public ne suffit pas si l’un des Pastes référencés est privé. Les mots de passe et le chiffrement des Pastes ne sont pas pris en charge. La configuration et la connexion AllDebrid sont enregistrées localement dans nuvio-addon/config.local.json ; ce fichier contient des clés en clair. Gardez-le sur votre PC et hors des archives distribuées. La page affiche uniquement l’état des connexions, jamais les clés enregistrées. Une clé facultative laissée vide est conservée ; le bouton Retirer permet de l’effacer après enregistrement.

## Les deux installations dans Nuvio

Dans Connexion, le bouton de liaison Nuvio affiche un code valable cinq minutes. Ouvrez la page officielle nuvio.tv/link proposée, connectez-vous et approuvez Alkoscan. Cette autorisation crée une session de votre compte Nuvio. Revenez dans les réglages : les profils apparaissent automatiquement. Choisissez votre profil puis cliquez sur Envoyer maintenant. Si ce profil est protégé, son PIN est demandé pour chaque envoi. Un profil qui utilise les addons du profil principal doit être installé depuis le profil principal.

L’envoi ajoute uniquement le manifeste sélectionné : vos autres addons sont conservés. Une adresse déjà présente ne crée pas de doublon. Rouvrez Nuvio pour charger le catalogue actualisé. Le PC qui héberge Alkoscan doit rester accessible au lecteur ; la liaison au compte ne transforme pas une adresse locale en hébergement Internet.

Sous Windows, les jetons de session Nuvio sont enregistrés séparément dans un fichier *.nuvio-session.json chiffré par DPAPI pour votre compte Windows. Ils ne sont jamais renvoyés dans la page de réglages. Déconnecter efface cette session locale ; l’addon déjà installé reste dans Nuvio. Sur les autres systèmes, la session reste uniquement en mémoire et nécessite une nouvelle liaison après redémarrage.

La seconde méthode reste disponible en permanence : choisissez l’adresse, cliquez sur Copier l’adresse puis collez le manifeste dans les réglages Addons de Nuvio. Elle fonctionne sans compte lié à Alkoscan. Les deux méthodes donnent accès aux catalogues par Paste et aux mêmes sources.

## Repères de résolution

Dans Affichage, l’option de couleurs ajoute des repères aux liens : 🟣 4K, 🟠 1440p, 🔵 1080p, 🟢 720p, 🟡 480p et ⚪ résolution inconnue. Elle est activée par défaut et peut être désactivée. Le texte de la résolution reste affiché. Les couleurs de texte et de fond des cartes sont gérées par Nuvio : le protocole d’addon ne permet pas de les imposer. Le rendu des pastilles dépend de la police de l’appareil. Le tri et la lecture ne changent pas.

## Les réglages de lecture

L’affichage propose quatre modes :

- Direct : un seul bouton qui lance exactement le premier lien après filtrage et tri. Il ne passe pas à une autre version.
- Résolution : un bouton par résolution, avec les versions ordonnées de ce groupe. Si le déblocage AllDebrid échoue, l’addon essaie le lien suivant du groupe. Après la redirection vers le média, l’addon ne contrôle pas les erreurs du lecteur.
- Compact : une ligne par version avec ses principaux formats et sa taille.
- Détaillé : une ligne par version avec le titre, la qualité, la taille et la source.

Filtres disponibles : résolutions, qualités WEBRip/HDRip/WEB-DL/Blu-ray/REMUX, priorité ou exigence HDR, codecs vidéo à écarter, inclusion 3D, ordre des langues séparé pour films/séries et animés, préférence multicanal et Atmos, formats audio à écarter, taille minimum/maximum, mots préférés et mots exclus. Les tailles inconnues restent présentes. Les filtres appliqués utilisent les indications exportées dans les Pastes.

Les langues sont prioritaires dans le tri, puis la résolution et la qualité. Les préférences HDR/audio et les mots préférés départagent les versions comparables. Les codecs cochés dans les formats à écarter sont exclus. Les mots sont traités comme du texte, sans exécuter d’expression régulière.

Les préférences commencent en mode Compact, toutes résolutions/langues/qualités activées, sans exclusion de codec et sans limite de taille. Les versions 3D sont masquées par défaut. Les changements ne sont appliqués qu’après Enregistrer les réglages.

## Catalogue téléchargé et cache de douze heures

Le cache appartient au service de l’addon. Nuvio lui demande les catalogues et les sources : il n’a pas à importer toute la bibliothèque. Au premier lancement sans cache, les index et Pastes sont téléchargés. Le catalogue complet est ensuite conservé à côté de la configuration, dans `config.local.json.catalog-cache.json` ; le mode serveur utilise `catalog-cache.json` sur son volume de données.

Les recherches suivantes utilisent le catalogue en mémoire. Après un redémarrage, la copie sur disque est restaurée sans téléchargement si elle correspond aux sources et à leur accès. Lorsqu’elle a plus de douze heures, elle reste utilisable pendant l’actualisation en arrière-plan. Le service programme aussi cette actualisation sans attendre une recherche. Les changements de sources invalident la copie précédente ; une modification des préférences de lecture conserve le catalogue déjà chargé.

Le bouton Actualiser force une mise à jour sans arrêter le service ni vider le catalogue disponible. Si un Paste est inaccessible ou invalide, le dernier catalogue complet est conservé et une nouvelle tentative est programmée après trente secondes. Une écriture disque qui échoue laisse également l’ancien cache intact. Le cache ne contient aucune clé API ni URL vidéo débloquée, mais ses liens Paste restent privés : gardez-le hors de GitHub et des archives distribuées.

La valeur par défaut est `43200` secondes, soit douze heures. L’ancien intervalle par défaut de `300` secondes est migré automatiquement ; les autres intervalles personnalisés sont conservés. Sources affiche la dernière mise à jour, la prochaine échéance et l’état de la copie. Le premier téléchargement, une correspondance IMDb/TMDb non encore connue et le déblocage AllDebrid restent des étapes réseau distinctes.

Le format interne JSONL évite de construire une chaîne JSON contenant toute la bibliothèque. Le cache est borné à 512 Mo par fichier et 16 Mo par entrée ; si la sauvegarde dépasse ces limites, le catalogue reste utilisable en mémoire et l’ancienne copie sur disque est conservée.

## Utiliser l’addon avec le PC éteint

Un autre appareil doit exécuter le service. Le paquet fournit Docker, un volume persistant et une interface privée accessible depuis un navigateur, notamment pour un NAS ou un Raspberry Pi à domicile. GitHub peut conserver le code, vérifier les modifications et servir de source aux mises à jour. Les réglages et le cache restent sur le volume privé, sans clé dans le dépôt. Le guide complet est dans [DEPLOIEMENT.md](DEPLOIEMENT.md).

AllDebrid indique que les accès depuis les VPS, services cloud et proxys ne sont pas autorisés. Les offres gratuites Oracle, Render ou Koyeb ne sont donc pas une solution recommandée pour la lecture avec AllDebrid. Le guide privilégie un appareil sur votre connexion résidentielle et précise les limites de ces offres. [Aide officielle AllDebrid](https://help.alldebrid.com/fr/faq/dedicated-servers).

## Plusieurs index, une ligne Nuvio par Paste

Ajoutez jusqu’à 32 index dans Sources. Leurs Pastes sont réunis dans l’ordre des index ; les codes et URLs équivalents, les index répétés et les Pastes partagés sont dédupliqués. L’ancien champ indexPaste est repris automatiquement à la lecture des configurations précédentes. En configuration manuelle, la liste indexPastes est prioritaire ; une liste vide efface les index même si un ancien champ indexPaste existe encore.

Le manifeste annonce un catalogue distinct pour chaque Paste chargé et chaque type présent. Les noms de l’index sont conservés : Film 1, Série 1, QC, Mangas, Documentaires, Concerts, Spectacles, etc. Les noms ambigus entre films et séries sont précisés. Les parties de l’index restent des listes distinctes.

Un titre présent dans plusieurs Pastes apparaît dans chaque liste concernée. La recherche et la pagination restent propres à chaque liste. Au clic sur une affiche, l’addon retrouve les versions de l’œuvre dans l’ensemble de vos sources.

Les affiches de catalogues de films/séries fournissant des identifiants IMDb ou TMDb peuvent aussi demander les sources Alkoscan. Kitsu, TVDB et les identifiants propres à un fournisseur ne sont pas pris en charge. Un titre ou épisode absent de vos Pastes ne donne aucun lien. Pour une série, sélectionnez un épisode.

## Installer cette mise à jour

1. Arrêtez l’ancien service avec Ctrl+C dans sa console.
2. Extrayez Alkoscan-Nuvio-1.3.0.zip dans un nouveau dossier.
3. Pour conserver les sources et la connexion existante, copiez uniquement votre propre nuvio-addon/config.local.json de l’ancienne installation vers le même sous-dossier de la nouvelle. Si vous utilisiez des exports locaux avec des chemins relatifs, conservez leur emplacement relatif ou adaptez les chemins.
4. Lancez Lancer-Addon-Nuvio.bat dans le nouveau dossier. Les réglages s’ouvrent ; un compte AllDebrid déjà enregistré reste connecté, et Reconnecter permet de passer par le nouveau code.
5. Dans Connexion, utilisez l’envoi au compte Nuvio ou copiez le manifeste. Si l’ancien addon est déjà présent à la même adresse, rouvrez Nuvio ; si ses catalogues restent en cache, retirez puis réajoutez-le depuis Nuvio.

Le numéro de version de l’application Alkoscan reste 1.3.3. L’addon possède sa version propre 1.3.0.

## Exploitation et dépannage

Le PC hôte doit rester allumé et joignable. Autorisez Node.js sur votre réseau privé si Windows le demande. Pour un usage sur le même réseau, aucune ouverture de port Internet n’est nécessaire. Le déblocage utilise la connexion Internet du PC : gardez le PC et le lecteur sur la même connexion pour cette installation locale. Les codecs lisibles dépendent de votre appareil.

Au démarrage, le catalogue est restauré depuis le disque ou téléchargé si aucune copie valide n’est disponible. Il est actualisé automatiquement toutes les douze heures, en arrière-plan. Actualiser dans Sources force un nouveau chargement sans bloquer les recherches. Une panne conserve l’ancien catalogue complet et déclenche une nouvelle tentative après trente secondes. Sans cache valide, toutes les sources doivent être lisibles au premier chargement.

Les liens directs sont obtenus lors de la lecture, puis réutilisés pendant trente secondes pour les sondes du lecteur. La vidéo est servie par le CDN, sans passer dans l’addon. Les fichiers supprimés, indisponibles ou refusés par AllDebrid ne sont pas lus.

Si le service ne démarre pas, fermez d’abord l’ancienne console et vérifiez les ports 7833 et 7834. Si Nuvio ne contacte pas l’addon depuis une affiche, retirez puis réajoutez son manifeste et vérifiez le réseau local. La console signale les recherches reçues et le nombre de choix. Le chemin privé de l’addon terminé par health.json renvoie les compteurs et un état du catalogue expurgé de secrets.

Sans clé AlkoPaste, vérifiez que l’index et tous les Pastes référencés sont accessibles sans connexion. Avec une clé renseignée, vérifiez ses droits ou retirez-la pour rétablir la lecture publique. Si une connexion par code expire ou échoue, annulez et recommencez. La saisie manuelle reste disponible en secours dans Connexion.

Les dates de diffusion des épisodes ne sont pas exportées : la lecture manuelle fonctionne, mais la rangée Next Up de NuvioTV peut omettre certains épisodes, notamment au changement de saison. L’addon ne fabrique pas ces dates.

## Configuration avancée et développement

Les réglages avancés du service sont disponibles dans Sources : adresse d’écoute, port, origine publique, délai des requêtes, pagination et limite de versions. Derrière un proxy HTTPS, publicUrl doit être une origine sans chemin, par exemple https://addon.exemple.fr. Le proxy transmet tous les chemins de l’addon. Le site Web de Nuvio peut bloquer un addon HTTP local depuis sa page HTTPS ; utilisez l’application sur le même réseau ou un hébergement HTTPS accessible au lecteur.

Les fichiers locaux doivent contenir un export Paste UTF-8. Les chemins relatifs sont résolus depuis le fichier de configuration. Limites : 32 index, 128 sources Paste après fusion et 10 Mo par source. Les exports à 12 ou 13 colonnes, les listes historiques et JSON, les épisodes multiples et les saisons spéciales sont pris en charge.

Dans nuvio-addon :

~~~powershell
npm.cmd start
npm.cmd run configure
npm.cmd run configure:terminal
npm.cmd run start:server
npm.cmd test
~~~

start et configure ouvrent la nouvelle interface. configure:terminal conserve l’ancien assistant. La variable ALKOSCAN_NUVIO_CONFIG choisit un autre fichier de configuration pour l’interface et le service. Le script server.mjs reste disponible pour un lancement du seul addon avec une configuration complète. Les tests utilisent uniquement des comptes, clés et services fictifs ; les connexions effectives se valident par l’utilisateur sur AllDebrid et Nuvio.

Ne distribuez jamais config.local.json, les fichiers *.settings-session.json et *.nuvio-session.json, les caches du catalogue, les fichiers temporaires de sauvegarde, .env, des clés, des contenus de Pastes, des dépendances installées ou des répertoires de compilation. Les sessions de réglages sont locales et leur fichier est supprimé à l’arrêt normal.

Sources : [authentification PIN AllDebrid](https://docs.alldebrid.com/#pin-auth), [API serveur Nuvio](https://nuvio.tv/docs/server-api), [protocole addon Nuvio](https://nuvio.tv/docs/addon-protocol), [protocole Stremio](https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/protocol.md), [Cinemeta](https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/advanced.md#getting-metadata-from-cinemeta), [API AlkoPaste](https://paste.lesalkodiques.com/api-docs).

## Charge et limites

Chaque actualisation lit au plus quatre sources à la fois, fusionne les lignes dans l’ordre des sources et prépare les libellés de recherche avant de remplacer le catalogue. Le plafond historique reste de 128 sources de 10 000 000 octets chacune. Pour abaisser la limite cumulée des textes UTF-8, régler la variable d’environnement `ALKOSCAN_NUVIO_MAX_BYTES` avant le démarrage. Par exemple, `134217728` fixe le budget à 128 Mio. Il s’agit du volume de fichiers et de Pastes, hors index, et non de la mémoire nécessaire aux objets JavaScript. Un dépassement pendant une actualisation automatique préserve le dernier catalogue complet.

Modifier uniquement les préférences conserve le serveur et ses sources. Le bouton d’actualisation force toujours leur rechargement. Les liens de lecture partagent une file de 64 clés distinctes au maximum. Chaque lecteur dispose d’un délai global pour la file et les essais de débridage égal à deux fois le délai réseau configuré, soit 30 secondes par défaut. La fermeture d’un lecteur interrompt son attente sans couper les requêtes des autres lecteurs.
