# Alkoscan dans Nuvio sans PC allumé

Le catalogue téléchargé et son cache sont conservés par le **service de l’addon**. Les recherches sont servies depuis cette copie et le service l’actualise toutes les douze heures. Nuvio n’a pas à télécharger toute votre bibliothèque. GitHub garde les sources et les modifications ; un appareil toujours allumé exécute l’addon et conserve ses données privées.

Avec AllDebrid, cet appareil doit rester sur votre connexion résidentielle : un NAS, un Raspberry Pi ou un petit serveur à la maison convient à ce rôle. AllDebrid indique que les proxys, serveurs dédiés ou privés, clouds et réseaux d’entreprise ne sont pas autorisés. Les modèles fournis visent donc un serveur personnel à la maison. [Règle officielle AllDebrid](https://help.alldebrid.com/fr/faq/dedicated-servers).

Les fichiers de déploiement ne créent aucun serveur et n’activent aucune facturation. L’appareil hébergeant le service doit rester allumé ; le PC utilisé pour préparer les sources peut être éteint.

## Préparer le dépôt GitHub

Créez un dépôt dédié et placez **le contenu de ce dossier** à sa racine : `package.json`, `cloud.mjs`, `lib`, `public`, `test`, `Dockerfile` et le dossier caché `.github` doivent y apparaître directement. Le dépôt peut être privé. Il ne faut pas envoyer toute l’application Alkoscan ni les dossiers de distribution.

Gardez hors du dépôt votre configuration réelle, les clés, les sessions, le fichier `.env`, les exports Paste et tous les caches. Les fichiers d’exemple sont vides ; les réglages réels se renseignent ensuite dans la page privée de l’addon. Le contexte Docker utilise aussi une liste de sources autorisées et exclut ces données.

Le workflow fourni lance les tests sur Node.js 22 et 24, puis vérifie la construction et le démarrage Docker avec des données fictives. Il ne télécharge pas votre catalogue et ne publie aucun cache dans les artefacts GitHub. Ces vérifications fonctionnent dans le dépôt dédié, où `.github/workflows/verify.yml` est à la racine.

GitHub Pages héberge des fichiers statiques ; il ne remplace pas le service Node.js. Une exécution périodique GitHub Actions ne maintient pas non plus un addon joignable en permanence. L’actualisation toutes les douze heures est réalisée par le service de l’addon. [Fonctionnement de GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages).

## Installer sur un NAS ou un Raspberry Pi

Docker Engine et le plugin Compose doivent être installés sur cet appareil. Les images utilisées prennent en charge ARM64 et x86-64. Récupérez votre dépôt dédié sur l’appareil avec son gestionnaire de projets Docker ou son terminal. Il n’est pas nécessaire d’y installer Node.js séparément.

1. Réservez une adresse IP locale fixe pour l’appareil dans votre routeur, par exemple `192.168.1.25`.
2. Copiez `.env.example` vers `.env` sur l’appareil, puis renseignez `ALKOSCAN_BIND_IP=192.168.1.25` et `ALKOSCAN_PUBLIC_URL=http://192.168.1.25:8080`, en adaptant l’adresse. Cette origine sera utilisée dans le manifeste et pour vérifier les accès à la page de réglages.
3. Générez une valeur aléatoire pour `ALKOSCAN_ADMIN_TOKEN` avec la commande proposée dans l’exemple et gardez-la dans le fichier `.env` de l’appareil. Ce secret est indépendant des clés AllDebrid, Paste et TMDb. Il ne doit pas être ajouté à GitHub.
4. Depuis le dossier du projet sur l’appareil, lancez :

```sh
docker compose up --build --detach
```

5. Ouvrez l’adresse de réglages privée indiquée par le service dans ses journaux. Vous pouvez la consulter depuis le navigateur d’un téléphone connecté au même réseau. Renseignez vos index, connectez AllDebrid, puis installez le manifeste dans Nuvio ou utilisez la liaison au compte Nuvio.

Les valeurs d’exemple restent limitées à `127.0.0.1` tant que vous n’avez pas renseigné l’IP du NAS. L’HTTP distant n’est accepté qu’après activation explicite du mode réseau privé, déjà prévue par `compose.yaml`, et pour les plages IPv4 privées `10.x`, `172.16.x` à `172.31.x` et `192.168.x`. Il faut indiquer la même adresse dans l’origine et dans l’adresse ouverte par le navigateur. Gardez cette installation sur votre réseau local ; aucune ouverture de port Internet n’est nécessaire.

Le volume nommé `alkoscan-data` conserve les réglages et le catalogue dans `/data`. L’addon s’exécute sous l’utilisateur `node`, sans accès administrateur dans son conteneur. Gardez le même nom de projet et le volume lors des mises à jour. [Volumes Docker](https://docs.docker.com/engine/storage/volumes/).

Si vous remplacez le volume nommé par un montage de dossier, ce dossier doit être accessible en écriture à l’UID 1000 du conteneur. La configuration et le cache doivent rester sur un stockage persistant. Une sauvegarde de ce volume est privée : conservez-la hors de GitHub.

Pour mettre à jour le code, récupérez les modifications approuvées de votre dépôt dans le gestionnaire du NAS, ou avec Git sur le serveur, puis relancez `docker compose up --build --detach`. Les volumes sont conservés. Le service gère l’actualisation du catalogue ; elle ne nécessite pas de mise à jour du code.

## HTTPS facultatif

Si votre NAS dispose déjà d’un reverse proxy HTTPS, faites-le pointer vers le port 8080 de l’addon et utilisez son origine HTTPS dans `ALKOSCAN_PUBLIC_URL`. Conservez le port de l’addon accessible uniquement au proxy. Le manifeste doit annoncer la même origine HTTPS.

Le fichier `compose.https.yaml` fournit une autre installation complète avec Caddy. Il remplace `compose.yaml` ; ce n’est pas un fichier à fusionner avec celui-ci. Renseignez `ALKOSCAN_DOMAIN` et l’IP d’écoute `ALKOSCAN_BIND_IP`, puis utilisez :

```sh
docker compose -f compose.https.yaml up --build --detach
```

Caddy publie les ports 80 et 443 de l’adresse choisie ; le port de l’addon reste dans le réseau Docker. Caddy doit pouvoir valider le domaine pour obtenir un certificat public, ou être configuré avec votre certificat existant. Les conditions dépendent de votre DNS et de votre installation réseau : le modèle ne configure pas le routeur ni le fournisseur DNS. [Conditions de l’HTTPS automatique Caddy](https://caddyserver.com/docs/automatic-https).

Les volumes Caddy conservent ses certificats. Les réglages de l’addon utilisent le même volume `alkoscan-data` que la version HTTP. Avec AllDebrid, gardez le service et le lecteur sur la connexion résidentielle prévue pour la lecture ; l’ajout de HTTPS ne change pas cette condition.

## À propos des hébergements gratuits

Une offre cloud gratuite ne résout pas la restriction AllDebrid ci-dessus. Il n’y a donc pas de déploiement cloud de lecture AllDebrid dans les fichiers fournis.

À titre d’information, la documentation Oracle consultée le 23 décembre 2026 annonce pour Ampere A1 Always Free **1 500 OCPU-heures et 9 000 Go-heures de RAM par mois**, équivalant à 2 OCPU et 12 Go de RAM, ainsi que 200 Go de volumes dans la région principale. La capacité peut manquer et Oracle peut récupérer une VM inactive. Ces quotas ne rendent pas ce type d’hébergement compatible avec AllDebrid. [Documentation Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm).

Render gratuit met les services en veille et ne propose pas de disque persistant ; un redémarrage perdrait le cache et la configuration. Les instances gratuites Koyeb ne peuvent pas recevoir de volume. Ces limites s’ajoutent à la restriction AllDebrid. [Render gratuit](https://render.com/docs/free), [volumes Koyeb](https://www.koyeb.com/docs/reference/volumes).

## Données conservées et accès

| Élément | Emplacement |
| --- | --- |
| Code et tests | Dépôt GitHub dédié |
| Sources, préférences et connexion AllDebrid | Configuration privée sur le volume du service |
| Catalogue téléchargé | Cache privé sur le même volume |
| Déblocage des liens de lecture | Service de l’addon lors de la lecture |
| Affichage et choix d’un film | Nuvio |

L’adresse d’administration donne accès aux réglages ; l’adresse du manifeste donne accès à votre addon. Gardez les deux pour vous. Sur un hébergement Linux, la liaison au compte Nuvio reste en mémoire et doit être refaite après redémarrage ; les réglages, la connexion AllDebrid et le catalogue persistent sur le volume.

Une panne de l’appareil rend l’addon indisponible. Une panne temporaire des Pastes conserve le dernier catalogue complet. Le cache améliore le temps de recherche ; le déblocage AllDebrid et le lancement du média restent des étapes réseau distinctes.
