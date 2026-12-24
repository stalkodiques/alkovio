# Diffusion GitHub des trois applications de test

Copier le workflow livré dans `.github/workflows/publish-test-release.yml` à la racine du dépôt. Le helper `Publish-Test-Release.py` et ses tests restent dans `nuvio-full-adaptations/`.

La publication se lance dans Actions avec un `run_id`, ou par un commit sur `main` créant/modifiant `nuvio-full-adaptations/release-request.json` :

```json
{"version":"0.1.1","run_id":"ID_DU_RUN_FULL_REUSSI"}
```

Renseigner le numéro réel du run terminé avec succès. Ce fichier contient uniquement la version et cet identifiant public. Pour le déclenchement par commit, seule la création ou la modification volontaire de cette demande sur `main` lance la publication. Les autres commits et les futures compilations ne la déclenchent pas ; le lancement manuel dans Actions reste disponible.

Le helper exige un run terminé avec succès, issu de `main` dans `stalkodiques/alkovio`, du workflow exact `full-clients-test.yml`. Il lit tous les jobs et choisit la dernière instance de chaque cible ; un retry TV seul peut donc réutiliser les jobs et artefacts Mobile/Desktop précédents du même run et du même commit. Les artefacts doivent être non expirés, porter leurs noms exacts et avoir un SHA256 conforme à celui de GitHub.

Les trois petites archives de rapports servent uniquement à lire les reçus de provenance : identifiant d’application, variante, commit amont, archive et correctif sont comparés aux sources du commit du run. Le build a déjà vérifié les ID des APK avant upload. La publication conserve les octets et signatures existants, sans reconstruire ni recompresser le ZIP Windows.

La prerelease `alkovio-test-0.1.1` contient seulement :

- `Alkovio-TV-Test-0.1.1.apk` ;
- `Alkovio-Telephone-Test-0.1.1.apk` ;
- `Alkovio-Windows-Test-0.1.1.zip` ;
- `SHA256SUMS.txt`.

Le tag pointe sur le commit testé ; les notes renvoient à ce commit et au run. Les rapports, caches, clés, profils et keystores ne sont pas joints. La release est créée en brouillon, puis rendue publique après upload. Tout tag ou release déjà présent est refusé, sans remplacement ni suppression. Une interruption laissant un brouillon exige de l’inspecter avant une nouvelle tentative. Les binaires publiés en release ne dépendent plus de la rétention de sept jours des artefacts Actions.

Permissions : `contents: write` et `actions: read` uniquement, avec le `GH_TOKEN` temporaire issu de `github.token`. Aucun secret personnel ou clé de signature supplémentaire n’est utilisé. Les essais de connexion, synchronisation et lecture restent à faire sur les appareils.

Références vérifiées : [API des artefacts](https://docs.github.com/en/rest/actions/artifacts), [jobs et filtres de tentatives](https://docs.github.com/en/rest/actions/workflow-jobs), [création de release avec gh](https://cli.github.com/manual/gh_release_create). Le workflow réutilise [checkout v7](https://github.com/actions/checkout/releases/tag/v7.0.1) et [setup-python v7](https://github.com/actions/setup-python/releases/tag/v7.1.0). La validation locale ne déclenche aucune publication.
