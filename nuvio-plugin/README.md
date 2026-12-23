# Alkoscan local — prototype 0.1.1 pour Full adaptées

Ce fournisseur JavaScript recherche les liens dans les Pastes depuis l’appareil qui exécute Nuvio. Il ne lance pas de serveur Node.js et ne transmet pas les clés à un serveur Alkoscan. Les fichiers statiques `manifest.json` et `providers/alkoscan.js` peuvent être distribués par un dépôt public, car ils ne contiennent aucun profil ni clé API.

Ce prototype nécessite les **versions Full adaptées avec le pont natif expérimental Alkoscan**. Les versions officielles actuelles ne fournissent pas ce pont ; les versions Play Store ne deviennent pas compatibles en important simplement ce manifeste. Sur une version sans pont, le fournisseur échoue avec un message explicite avant toute requête réseau.

## Fonctionnement

Nuvio appelle `getStreams(id, mediaType, season, episode)` en ouvrant les sources d’un film ou d’un épisode. Le fournisseur accepte directement les identifiants TMDb numériques. Si la version adaptée lui transmet un identifiant IMDb (`tt` suivi de 7 à 10 chiffres), il demande sa correspondance TMDb au service public Cinemeta, après vérification de l’identité et du type exacts. Cette requête ne nécessite aucune clé TMDb et ne transmet aucun accès AllDebrid ou AlkoPaste.

Le profil injecté par l’application adaptée est validé avant toute requête. Une fois l’identifiant TMDb disponible, le fournisseur restaure le catalogue privé local et télécharge les index/Pastes si aucune copie valide n’existe. Le cache reste indexé par TMDb ; la correspondance IMDb n’en modifie ni le format ni l’empreinte des sources. Un catalogue doit fournir un identifiant TMDb ou IMDb compatible : la recherche par titre et les autres formats d’identifiants ne sont pas pris en charge.

La copie est réutilisée pendant douze heures et reste sur chaque appareil. Après expiration, la prochaine recherche tente une actualisation ; une panne conserve le dernier catalogue complet. Le JavaScript étant exécuté seulement à la demande puis fermé par Nuvio, il ne programme pas de tâche de douze heures lorsque l’application est fermée. Le cache est propre à l’appareil ; seuls les réglages doivent être synchronisés par les applications adaptées.

Les mêmes parseurs, filtres, tris et repères de résolution que l’addon serveur sont regroupés dans ce script. Le mode Direct tente exactement le premier lien après filtrage/tri et n’essaie pas une autre version si ce lien échoue. Les autres modes retournent au maximum cinq versions et tentent au maximum cinq déblocages AllDebrid. Le prototype débloque ces liens pendant la recherche : le contrat des scripts examiné ne possède pas de rappel de résolution au clic.

**Les rangées de catalogue par Paste ne font pas partie de ce prototype.** Les scripts fournissent ici des sources depuis les affiches des catalogues de Nuvio. Le téléchargement local du catalogue sert à retrouver ces sources, pas à ajouter des rangées à l’accueil de Nuvio.

## Contrat natif expérimental

L’application adaptée injecte les deux objets ci-dessous uniquement au fournisseur dont l’identifiant est exactement `alkoscan` :

- `ALKOSCAN_PROFILE` : objet JSON version 1, limité à 16 384 octets, avec `indexPastes`, `pastes`, `preferences`, `allDebridApiKey`, `pasteApiKey` facultative et `maxStreams` de 1 à 5. Les valeurs personnelles sont apportées par la configuration privée de l’application, jamais par les fichiers publics du dépôt.
- `ALKOSCAN_CACHE.read()` : retourne une chaîne UTF-8 ou `null` depuis le cache privé du profil et du fournisseur.
- `ALKOSCAN_CACHE.write(rawString)` : enregistre atomiquement cette chaîne dans le même espace privé et retourne un booléen. La taille maximale est de 64 000 000 octets UTF-8.

Le runtime doit aussi fournir `fetch`, `URL` et SHA-256 via Web Crypto ou CryptoJS. `TextEncoder` et `Uint8Array` servent uniquement au chemin Web Crypto ; le fournisseur n’en a pas besoin pour appeler `CryptoJS.SHA256`. La validation des liens prend en charge les shims URL natifs sans champs `username` et `password` : l’autorité, le protocole, l’hôte et le port sont contrôlés explicitement. Le script ne remplace pas un pont manquant par une URL de dossier AllDebrid : seuls les liens HTTP/HTTPS effectivement renvoyés par un déblocage réussi deviennent des sources vidéo.

Le cache contient les identifiants et noms des Pastes, les titres et les clés de liens présentes dans leurs exports. Il ne contient pas les clés API ou les liens vidéo débloqués. L’empreinte des sources inclut l’accès AlkoPaste sous forme de SHA-256 ; une modification de cet accès invalide la copie précédente. Les préférences et la clé AllDebrid n’invalident pas un catalogue déjà téléchargé.

## Limites du prototype

- 32 index et 128 Pastes distincts ; 10 000 000 octets de texte par Paste et 48 Mio de texte cumulé par chargement.
- Réponse de l’API AlkoPaste encapsulée en JSON limitée à 64 000 000 octets, puis contenu décodé limité à 10 000 000 octets ; réponses AllDebrid et Cinemeta limitées à 1 000 000 octets chacune.
- Le pont réseau adapté doit autoriser ces tailles seulement au fournisseur Alkoscan. Une réponse tronquée par un ancien runtime n’est pas acceptée.
- Les délais d’exécution imposés par l’application native s’appliquent toujours au premier téléchargement. Les tests de moteur utilisent des sources fictives ; ils ne prouvent pas la vitesse d’un grand index réel sur chaque appareil.
- Un cache disque indisponible ne bloque pas la génération complète en mémoire de l’appel courant ; une invocation future devra restaurer l’ancienne copie ou retélécharger.
- Internet reste nécessaire pour télécharger les Pastes, débloquer les liens avec AllDebrid et lire les vidéos. Un identifiant IMDb nécessite également une correspondance publique Cinemeta valide ; cette métadonnée est demandée à chaque recherche IMDb et n’est pas enregistrée dans le cache des Pastes.

## Construire et vérifier

Node.js 22 ou supérieur suffit pour les outils de développement. Aucune dépendance npm n’est nécessaire :

```sh
npm run build
npm test
```

Le script de construction reprend les trois modules canoniques dans `../nuvio-addon/lib` lorsqu’ils sont présents et met à jour leurs copies dans `shared`. Dans une extraction autonome contenant seulement ce projet, les copies `shared` permettent de reconstruire le même fournisseur. Les modules sont isolés dans des fonctions pour éviter les collisions de noms ; le fichier regroupé n’utilise ni imports ESM, ni module Node au runtime.

Les tests exécutent le fournisseur dans des contextes JavaScript VM, avec profil et cache natifs simulés et des réponses HTTP fictives. Ils vérifient les trois catégories d’appareils au niveau du contrat de pont, pas l’exécution dans une APK native réelle. Aucune connexion effective à un compte n’est déclenchée.

Gardez hors des dépôts et livraisons les profils réels, les clés, les caches, les exports Paste et les dépendances installées. L’intégration et la synchronisation des profils privés dans les applications Full adaptées sont des travaux distincts du moteur JavaScript fourni ici.
