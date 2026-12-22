# skifer-atlas (core)

Cœur Python du module Skifer Atlas et API locale servie en sidecar de l'application de bureau. Voir le README à la racine du dépôt.

Depuis la racine, `python scripts/mesure_rang_k.py <dossier>` mesure la dépendance à une ligne de rang k par entité et produit un tableau agrégé.

Le [guide du tableau des causes](../docs/guides/mesure-gabarit.md) décrit la mesure complémentaire du gabarit sur des pages privées.

## CLI `atlas`

```sh
uv run atlas init . --id exemple --name "Exemple" --account alice  # initialise le dossier courant
uv run atlas validate tests/fixtures/documents/*.yaml          # 0 si tout est valide, 1 sinon
uv run atlas validate --format json fichier.yaml               # erreurs {path, node_id, code, message}
uv run atlas schema --out schemas/atlas-document.v1.schema.json

uv run atlas check tests/fixtures/documents/revenu-net.yaml   # graphe, colonnes, sémantique figée
uv run atlas check --with revenu-net.yaml revenu-net--nordis-de.yaml   # une variante se contrôle résolue
uv run atlas resolve revenu-net--nordis-de.yaml revenu-net.yaml --out resolu.yaml
uv run atlas normalize revenu-net.yaml                         # forme normalisée atlas1
uv run atlas fingerprint revenu-net.yaml                       # sha256:atlas1:…
uv run atlas diff revenu-net.yaml revenu-net--nordis-de.yaml   # 0 identiques, 2 écarts, 3 écart critique
uv run atlas diff a.yaml b.yaml --format json                  # rapport conforme à schemas/diff-report.v1.schema.json
uv run atlas extract script.sql --dialect databricks --out brouillons   # 0 tout traduit, 2 résidus à revoir, 3 à reprendre
uv run atlas extract notebook.py --dialect snowflake --format json      # brouillons sur stdout, rapport sur stderr

uv run atlas compile ../examples/espace-nordis/kpis/revenu-net.yaml --dialect snowflake   # SQL d'un dialecte
uv run atlas compile revenu-net.yaml --period FY2026_Q1 --perimeter entite:in:FR --by entite
uv run atlas compile revenu-net.yaml --compilability          # statut JSON par dialecte ; 2 si un dialecte est exclu

Avec `--out`, `atlas compile` écrase le fichier cible s'il existe déjà.
uv run atlas run ../examples/espace-nordis/kpis/revenu-net.yaml --data tests/fixtures/compile/revenu-net   # CSV
uv run atlas compare ../examples/espace-nordis revenu-net --variants nordis-de,nordis-fr --scope fy2026-mois-entite --duckdb-data tests/fixtures/compare/revenu-net   # 0 dans la tolérance, 2 écarts
uv run atlas compare ../examples/espace-nordis revenu-net --variants nordis-es --scope fy2026-mois-entite --duckdb-data tests/fixtures/compare/revenu-net   # from scratch, rebranchée par binding : 75 %
uv run atlas compare groupe-nordis revenu-net --variants nordis-de --period FY2026_Q4 --by mois_fiscal,entite --format json   # espace du registre, sur ses points d'accès
```

`atlas init [dossier] --id <identifiant> --name <nom>` écrit `atlas.yaml` et
`governance.yaml` à la racine (dossier courant par défaut). Options : `--sector`,
`--entity` répétable, `--account`, `--member-name` et `--main-branch` (défaut `main`).
Le compte est référent ; sans `--account`, Atlas utilise `ATLAS_ACCOUNT`, sinon le nom Git.
La commande refuse si un des fichiers existe déjà, sans le modifier. Elle ne lance aucune commande Git qui modifie le dépôt ou touche le réseau :
valider puis pousser les fichiers pour rejoindre l'espace par l'adresse du dépôt. Codes :
0 en cas de succès, 1 pour un refus, 2 pour une erreur d'usage.

`--with` fournit les KPI référencés par `kpi_ref` et le canonique d'une variante. `check` sort en 1 s'il reste une erreur ; avertissements et infos n'empêchent rien. Un champ d'expression SQL (calcul, métrique, condition `{expr: …}`) doit contenir une expression, et non une instruction ou une requête complète : sinon `invalid_value` (ADR 0074).

Le modèle des documents (dix types de nœuds, concept, KPI, déclinaison) est dans `src/skifer_atlas/model/` ; spécification : `docs/plans/0001-*.md` (modèle), `docs/plans/0002-*.md` (contrôles, résolution, empreinte), `docs/plans/0003-*.md` (diff, dans `src/skifer_atlas/diff/`) et `docs/plans/0004-*.md` (extraction, dans `src/skifer_atlas/extract/` ; brouillons : ADR 0006). Exemples dans `tests/fixtures/documents/`, contre-exemples dans `tests/fixtures/documents-invalid/`.

`atlas extract` écrit un brouillon par requête (`SELECT`, `CREATE … AS SELECT`, `INSERT … SELECT`) d'un script `.sql` ou d'un notebook `.py`/`.ipynb`. Un brouillon marque `TODO` ce que le SQL ne dit pas et liste ses résidus dans `extraction.residues` ; s'il en reste un bloquant, il est en `status: needs_curation`. Démonstration : `examples/extraction/`.

`atlas compile` produit le SQL Databricks, Snowflake ou DuckDB d'un document : une CTE par nœud, et des contrôles de cardinalité qui font échouer la requête en citant le nœud. Les calendriers fiscaux sont lus dans le dossier `calendars/` de l'espace, ou dans celui que désigne `--calendars`. `atlas run` charge chaque source depuis `<dossier>/<table>.csv` (ou `.parquet`) dans une base DuckDB en mémoire, puis exécute le SQL DuckDB. Pour un même résultat sur les trois moteurs, une division se calcule en `DOUBLE` et rend `NULL` sur un diviseur nul (`CAST(a AS DOUBLE) / NULLIF(b, 0)`), la semaine commence au lundi sans dépendre de `WEEK_START` en Snowflake, et la garde des contrôles est évaluée même sur une sortie vide. Les horodatages ne dépendent d'aucun paramètre de session : les casts portent le type sans fuseau (`TIMESTAMP_NTZ`, `TIMESTAMPNTZ`), et une source Databricks ou Snowflake lit chaque colonne `timestamp` en heure murale de son fuseau déclaré, qu'elle soit stockée comme instant (`TIMESTAMP` Databricks, `TIMESTAMP_LTZ` ou `TIMESTAMP_TZ` Snowflake) ou non. Une colonne sans fuseau (`TIMESTAMP_NTZ`) est supposée écrite dans son fuseau déclaré : si l'outil de chargement y écrit de l'UTC, la colonne déclare `timezone: UTC`. Spécification : `docs/plans/0007-*.md`, `0021-*.md`, `0030-*.md` et `0031-*.md`, choix de forme : ADR 0010, 0025, 0034 et 0036.

Un fichier `calendars/<clé>.yaml` peut déclarer une liste `grains` non vide, sans doublon,
parmi `day`, `week`, `month`, `quarter` et `year`. Il porte alors une version textuelle
et un fuseau IANA. Chaque période a un nom unique dans le calendrier, un grain déclaré et
trois dates ISO entre guillemets. Exemple de mois fiscal avec des bornes décalées par rapport au mois civil.

```yaml
key: fiscal
version: "2026.1"
timezone: Europe/Paris
grains: [month, quarter]
periods:
  - {name: M01, grain: month, start: "2025-10-06", end: "2025-11-02", value: "2025-10-06"}
  - {name: Q1, grain: quarter, start: "2025-10-06", end: "2026-01-04", value: "2025-10-06"}
```

Chaque grain contient au moins une période. Les bornes sont inclusives. Deux périodes successives
du même grain se suivent au jour près. Chaque `value` est unique dans son grain. Un trimestre peut
recouvrir plusieurs mois. Un nœud `period` écrit la date de début de la période de son grain.
Une date hors des périodes de ce grain fait échouer l'exécution. Au grain `day`, le nœud écrit
la date elle-même et vérifie qu'elle appartient à une période de chaque grain du calendrier.

Sans la clé `grains`, Atlas conserve le format historique et déduit le grain de la durée des
périodes. Pour les deux formats, `atlas check` et `atlas compile` signalent
`calendar_grain_unsupported` si le nœud demande un grain fiscal absent, sauf `day`.
Les deux commandes et `atlas run` utilisent le même dossier `calendars/` ou celui passé avec
`--calendars`. Le calendrier `civil` découpe toujours les dates selon les bornes civiles.

`atlas compare` exécute le canonique, rebranché sur les sources de chaque déclinaison, puis la déclinaison, sur le scope choisi. Il compare ensuite les deux, cellule par cellule. Avec `--duckdb-data`, tout tourne dans DuckDB : chaque table se lit dans `<dossier>/<entité>/<table>.csv`. Sinon, chaque déclinaison passe par le point d'accès de son entité, avec les identifiants de l'utilisateur. Les résultats vont dans `atlas.duckdb`, schéma `results` (dans un fichier temporaire pour un dossier, sauf `--db`). En mode `from_scratch`, une colonne du canonique se retrouve par l'attribut de concept que lui donne son `binding` (sinon son nom). Seules les colonnes lues par le canonique ou rattachées au concept sont exigées, et une source sans équivalent dans la déclinaison reste commune. Sinon : `canonical_not_rebindable`, avec les colonnes manquantes. Une source commune est annoncée par l'aperçu (alerte `common_source`) et gardée avec le résultat (`common_sources`, plan 0029, ADR 0033). Spécification : `docs/plans/0009-*.md` et `docs/plans/0022-*.md`, choix : ADR 0012 et 0026.

### Export local pour Skifer

Depuis le dossier contenant `atlas.yaml`, exécuter la commande sur un arbre Git propre.

```sh
atlas export <kpi-id> --target <duckdb|databricks|snowflake|fabric> --out <dossier> [--schema main] [--entities id1,id2] [--variant entité] [--construction view|pipeline]
```

`--out` désigne un dossier vide ou à créer. Le modèle lit la relation `<schema>.atlas_<kpi>`. Le manifeste énumère par
défaut toutes les entités de l’espace, dans leur ordre de déclaration.
`--entities` sélectionne leurs identifiants dans `atlas.yaml`. Chaque périmètre
doit porter une condition `equals` ou `in` sur la colonne `entity_column` du KPI.

Un KPI du gabarit produit un pipeline strict dans `bridge.yaml`. Publier d’abord les
éventuelles préparations citées dans `tables`, dans le schéma choisi, sous le nom de
leur fichier sans extension. Une source `depends_on` exige le produit et la version
indiqués. Un KPI hors gabarit suit le chemin vue avec la cause affichée.
`--construction pipeline` exige le gabarit et `--construction view` demande la vue historique.

Le dossier livre aussi les définitions, le modèle sémantique, les calendriers nommés
et le manifeste `export.yaml`. Le calendrier civil est intégré au moteur. Atlas contrôle
les fichiers avant de rendre le dossier disponible. Le code de sortie vaut 0 pour un export
écrit, 1 pour un refus et 2 pour une erreur d’usage.

### Contrôler une table publiée

Depuis l’espace Git propre qui a servi à la publication, choisir le fichier DuckDB ou un point Databricks déclaré dans le clone Atlas.

```sh
atlas certificate check revenu-net --table reports.revenu_net --duckdb /chemin/publication.duckdb --schema main
atlas certificate check revenu-net --table gold.reports.revenu_net --point entrepot-groupe --entities nordis-fr,nordis-de --json
```

Le contrôle reprend `--schema` (par défaut `main`) et `--entities` (par défaut toutes les entités) de `atlas export`. Ces valeurs figurent dans les deux sorties. Reprendre les options de la publication, même si la table servie se trouve dans un autre schéma. `--registry-schema` désigne le registre Skifer, par défaut `_skifer_certification`.

Atlas cherche le dernier run promu de la table. Le commit et le SHA-256 du KPI déterminent la couverture. Pour une définition couverte, un écart sur les artefacts du réexport rend le certificat expiré. Atlas exécute ensuite le SELECT du KPI avec les droits du lecteur et compare le nombre de lignes par valeur d’entité aux totaux du run. Si les mesures certifiées sont lisibles, chaque entité affiche ses comptes certifié et observé. Un refus de lecture rend le contrôle indisponible (droits) et la réponse omet les comptes.

| Code de `certificate check` | Résultat |
|---|---|
| 0 | Certifié, définition couverte, lecture complète |
| 3 | Certificat expiré, définition différente ou lecture partielle |
| 4 | Lecture indisponible, y compris en l’absence de promotion ou de matrice lisible |
| 1 | Erreur de contrôle ou choix de connexion invalide |

La route protégée `POST /api/workspaces/{ws}/certificates/{kpi}/check` prend un corps JSON tel que `{"table":"gold.reports.revenu_net","point":"entrepot-groupe","schema":"main"}`. Les champs facultatifs sont `schema`, `entities` et `registry_schema`. Le serveur accepte uniquement un point déclaré. L’ouverture d’un fichier DuckDB en lecture seule est réservée à la CLI.

Pour joindre le contrôle courant à une comparaison, passer `table` et `point` à `GET /api/workspaces/{ws}/comparisons/{id}`, avec les mêmes options de réexport. La clé `certificate_check` contient les trois verdicts, chacun avec sa raison. En CLI, `atlas compare` accepte `--table` et la même sélection de connexion que `certificate check`. Le contrôle est recalculé à la demande au commit indiqué dans sa réponse.

Le code de sortie d’`atlas compare` reste celui de la comparaison numérique : il ne reflète pas les trois verdicts. Une automatisation qui doit échouer sur un certificat expiré, une définition différente ou une lecture partielle ou indisponible appelle `atlas certificate check`.

## API locale

Le serveur n'écoute que sur `127.0.0.1` et refuse de démarrer sans token de session : dans l'application, Tauri choisit le port et génère le token (`ATLAS_PORT`, `ATLAS_TOKEN`). Les données (registre des espaces, clones, index `atlas.duckdb`) sont dans le dossier de données de l'utilisateur, ou dans `ATLAS_DATA_DIR` s'il est défini. La CLI et le serveur peuvent ouvrir la même base : DuckDB verrouille le fichier, l'un attend que l'autre l'ait refermé, au plus 10 s, puis répond `index_busy` (503) ; plan 0028, ADR 0032.

```sh
export ATLAS_TOKEN=$(openssl rand -hex 16)
ATLAS_PORT=8765 uv run skifer-atlas-server
ATLAS_DEV_NO_TOKEN=1 uv run skifer-atlas-server   # mode dev seul : interface dans un navigateur, sans Tauri
```

Routes des plans 0005 et 0006, toutes avec l'en-tête `Authorization: Bearer <token>` :

```sh
H="Authorization: Bearer $ATLAS_TOKEN"; API=http://127.0.0.1:8765/api/workspaces
curl -H "$H" $API                                                     # espaces du registre local, avec counts {kpi, concept, open_proposals}
curl -H "$H" -H 'Content-Type: application/json' -d '{"id":"acme","name":"Acme","sector":"Industrie","entities":["acme-fr"]}' $API
curl -H "$H" -H 'Content-Type: application/json' -d '{"remote_url":"/chemin/vers/depot.git"}' $API/join
curl -H "$H" -X POST $API/acme/sync                                   # fetch + avance rapide, 409 sync_conflict si divergence ; réindexe, rend reindexed et synced_at ; tague les versions fusionnées hors d'Atlas (warnings versions_tagged, plan 0020)
curl -H "$H" "$API/acme/catalog?q=ca%20net&domain=finance&kind=kpi"   # aussi owner=, status=
curl -H "$H" $API/acme/catalog/facets                                 # valeurs des filtres, avec libellés (plan 0011)
curl -H "$H" $API/acme/index                                          # {fresh} : false si la prochaine lecture reconstruit
curl -H "$H" $API/acme/documents/revenu-net/summary                   # aperçu : variation, déclinaisons, référencé par, dernière comparaison
curl -H "$H" $API/acme/documents/revenu-net                           # ligne d'index, diagnostics, YAML
curl -H "$H" $API/acme/documents/revenu-net/versions                  # tags doc/<id>/v<n>
curl -H "$H" $API/acme/documents/revenu-net/versions/3                # contenu exact au tag
curl -H "$H" $API/acme/documents/revenu-net/dependencies              # references, referenced_by, impact
curl -H "$H" $API/acme/documents/revenu-net/sheet                     # fiche (plan 0012) : aperçu, validation, sémantique, déclinaisons, implémentations, scopes
curl -H "$H" "$API/acme/documents/revenu-net/layout?version=3"         # graphe disposé (couche, rang) et texte des cartes ; sans version : la courante
curl -H "$H" "$API/acme/documents/revenu-net/diff?base=3&other=4"      # écarts entre deux versions (plan 0003)
curl -H "$H" -X POST $API/acme/documents/revenu-net/implementations/acme-fr/databricks/extract  # SQL extrait et diff au canonique
curl -H "$H" $API/acme/documents/revenu-net/draft                     # YAML courant, version incrémentée
```

Éditeur de graphe (plan 0013). Le document circule en JSON, le YAML n'est rendu que par le serveur, dans l'ordre canonique ; brouillons et positions sont dans le dossier de l'espace (`.atlas/drafts/`, `.atlas/layout/`), hors dépôt :

```sh
J='Content-Type: application/json'; ED=$API/acme/editor
curl -H "$H" $ED/documents/revenu-net                                 # copie en v5, brouillon et positions, vocabulaire fermé, calendriers, domaines
curl -H "$H" -H "$J" -d '{"document":{…},"node_id":"n03"}' $ED/check  # problèmes, état (schéma, cycle, compilable), colonnes par nœud, SQL du nœud, YAML
curl -H "$H" -H "$J" -d '{"text":"label: [ouvert"}' $ED/parse          # YAML → document, ou le problème et sa ligne
curl -H "$H" -H "$J" -d '{"kind":"kpi","id":"marge-nette","label":"Marge nette","domain":"finance","owner":"claire.m"}' $ED/documents  # 409 document_exists si l'id est pris
curl -H "$H" -X PUT -H "$J" -d '{"document":{…},"positions":{},"highest":7,"base_version":4}' $ED/documents/revenu-net/draft
curl -H "$H" -X DELETE $ED/documents/revenu-net/draft
curl -H "$H" -H "$J" -d '{"document":{…}}' $ED/preview                 # nature de la proposition, validations requises, diff à la version courante
```

Propositions et gouvernance (plan 0006). `document_yaml` est le document entier ; `base_version` est la version courante du document, `null` pour un nouveau :

```sh
J='Content-Type: application/json'
curl -H "$H" -H "$J" -d '{"document_yaml":"…","justification":"Remises incluses.","base_version":4}' $API/acme/proposals
curl -H "$H" "$API/acme/proposals?domain=finance&status=open"         # aussi kpi=, author=, entity= ; status=merged|closed|all
curl -H "$H" "$API/acme/proposals?for_me=true"                        # celles qui attendent ma revue (awaiting_me)
curl -H "$H" $API/acme/proposals/1                                    # justification, diff, revues, commentaires, YAML, viewer (ce que je peux faire, et pourquoi pas)
curl -H "$H" -H "$J" -d '{"body":"Et les avoirs ?"}' $API/acme/proposals/1/comments
curl -H "$H" -H "$J" -d '{"event":"approve"}' $API/acme/proposals/1/reviews   # ou request_changes, avec un body non vide (422 comment_required)
curl -H "$H" -X POST $API/acme/proposals/1/merge                      # 409 not_ready tant que le décompte n'y est pas
curl -H "$H" "$API/acme/proposals/queue?status=open"                  # écran 10.4 : file, review_domains, domaines, entités, membres
curl -H "$H" $API/acme/proposals/1/graphs                             # deux graphes disposés, diff 0003, surcharges hors points et récurrentes
curl -H "$H" $API/acme/governance                                     # gouvernance, diagnostics, rôle, single_referent
curl -H "$H" -H "$J" -d '{"governance":{…},"justification":"…"}' $API/acme/governance
curl -H "$H" $API/acme/admin                                          # écran 10.7, référents d'espace seulement (403 sinon) : gouvernance, base_digest, KPI et documents par domaine, plateformes, dépôt
curl -H "$H" -H "$J" -d '{"governance":{…},"base_digest":"…"}' $API/acme/admin/governance   # proposition, fusionnée aussitôt par un référent seul ; 409 stale_base, 422 no_change, 422 domain_in_use (domaine retiré qui porte encore des documents), 503 index_busy ou index_unavailable (index occupé ou indisponible pour le vérifier)
curl -H "$H" -H "$J" -d '{"remote_url":"/chemin/vers/depot.git"}' $API/acme/remote
```

Les fetchs d'un même clone passent un à un : synchronisation, écran Propositions et fusion attendent leur tour au lieu de se disputer les références (ADR 0035).

L'hébergeur se déduit de l'adresse du dépôt : GitHub (`https://github.com/…` ou SSH), ou un dépôt nu local (`LocalHost`, pour les tests et les démonstrations). Le jeton GitHub s'obtient par le device flow et va au coffre de l'espace (`<espace>/@github`, plan 0025, ADR 0029). Git le reçoit par un assistant d'identification, jamais dans l'URL ni dans `.git/config` (ADR 0009) :

```bash
curl -H "$H" $API/acme/github                                         # configured, applies, state, source, account : jamais de jeton
curl -H "$H" -H "$J" -d '{"workspace":"acme"}' http://127.0.0.1:8765/api/github/device   # user_code et verification_uri à afficher ; sans espace : pour rejoindre un dépôt privé
curl -H "$H" -X POST http://127.0.0.1:8765/api/github/device/<flow>   # pending, connected (jeton au coffre), denied, expired, store_failed (coffre indisponible)
curl -H "$H" -X DELETE $API/acme/github                               # retire le jeton du coffre de ce poste
curl -H "$H" -H "$J" -d '{"remote_url":"https://github.com/…","github_flow":"<flow>"}' http://127.0.0.1:8765/api/workspaces/join
# Proposer les fichiers Atlas sur une branche, sans rejoindre encore :
curl -H "$H" -H "$J" -d '{"remote_url":"https://github.com/…","github_flow":"<flow>","id":"maison","name":"Maison","sector":"Luxe","entities":["fr"]}' http://127.0.0.1:8765/api/workspaces/initialize
```

Pour rejoindre un dépôt privé, le jeton reste dans le flux jusqu'à l'adhésion. Si celle-ci échoue après le clonage, Atlas restaure l'ancien jeton du coffre, s'il existait, et conserve le nouveau dans le flux pour réessayer. Si l'adhésion réussit, le nouveau jeton remplace l'ancien.

Variables d'environnement :

- `ATLAS_GITHUB_CLIENT_ID` : le client OAuth GitHub d'Atlas, avec le device flow activé. C'est un identifiant public : la build de release le fixe à la compilation de l'app Tauri, qui le passe au serveur. Sans lui, `github_not_configured` ;
- `ATLAS_GITHUB_TOKEN` : repli sans coffre, pour les tests et l'intégration continue. Un jeton de l'espace expiré ou refusé ne déclenche pas ce repli : utiliser « Reconnecter GitHub » dans l'app, ou retirer le jeton de l'espace avec `DELETE …/github` avant de réessayer ;
- `ATLAS_GITHUB_URL` et `ATLAS_GITHUB_API_URL` : GitHub Enterprise, ou un faux serveur ;
- `ATLAS_ACCOUNT` : l'identité de l'utilisateur avec un dépôt local. À défaut, c'est le nom Git de l'utilisateur.

Les compteurs de la liste des espaces se calculent sans réseau : l'index du clone, et les propositions ouvertes qui attendent la revue de l'utilisateur d'après le dernier fetch (`awaiting_me` : un autre auteur, un compte habilité, pas encore d'avis sur le dernier commit). Un compteur indisponible vaut `null`.

Une erreur métier répond `{"detail": {"code", "message"}}`, plus `issues` quand il y a des diagnostics (`workspace_exists`, `sync_conflict`, `credentials_in_url`, `stale_base`, `not_ready`, `invalid_document`, `branch_protected`, `git_missing`…). Le dépôt d'un espace (`src/skifer_atlas/repo/`) et son index (`src/skifer_atlas/index/`) suivent `docs/plans/0005-*.md` et l'ADR 0007 ; la gouvernance, les hébergeurs et les propositions (`governance/`, `githost/`, `proposals/`) suivent `docs/plans/0006-*.md` et les ADR 0008 et 0009. Le test réel contre GitHub ne tourne qu'avec `ATLAS_GITHUB_TEST_REPO=owner/repo` et `ATLAS_GITHUB_TOKEN` : `uv run pytest -m github`. Démonstration : `examples/espace-nordis/`.

Connexions aux plateformes (plan 0008). Les points d'accès, sans secret, sont dans `access_points.yaml` à la racine du dépôt de l'espace ; les identifiants de l'utilisateur sont dans le trousseau de l'OS, service `skifer-atlas`, compte `<espace>/<point d'accès>`. Aucune route ne renvoie de jeton :
Le connecteur BigQuery REST accepte un jeton déjà obtenu ; son authentification et son exposition dans les connexions viendront au point 3 du plan 0037.

```sh
curl -H "$H" $API/acme/connections                                    # points d'accès, my_access: connected|expired|never
curl -H "$H" -H "$J" -d '{"access_point":{"id":"dbx-fr","platform":"databricks","host":"https://adb-….azuredatabricks.net","warehouse_id":"…","schema":"gold.finance","owner":"claire.m"},"justification":"…"}' $API/acme/connections   # proposition
curl -H "$H" -X POST $API/acme/connections/dbx-fr/authorize           # {authorize_url} à ouvrir dans le navigateur
curl -H "$H" $API/acme/connections/dbx-fr/status                      # état, flux OAuth en cours ; rafraîchit au besoin
curl -H "$H" -X PUT -H "$J" -d '{"token":"dapi…"}' $API/acme/connections/dbx-fr/token   # repli : token personnel
curl -H "$H" -X POST $API/acme/connections/dbx-fr/test                # {ok, latency_ms, error}
curl -H "$H" -X DELETE $API/acme/connections/dbx-fr/token             # retire du coffre, révoque côté Databricks
curl -H "$H" $API/acme/connections/platforms                          # écran 10.6 : plateformes autorisées, {id, label, supported}
curl -H "$H" -H "$J" -d '{"access_point":{…}}' $API/acme/access-point-draft/authorize   # brouillon : OAuth avant de le proposer
curl -H "$H" -H "$J" -d '{"access_point":{…}}' $API/acme/access-point-draft/status      # état du brouillon et de son flux
curl -H "$H" -H "$J" -d '{"access_point":{…}}' $API/acme/access-point-draft/test        # test du brouillon
curl -H "$H" -H "$J" -d '{"user":"anna@acme.example"}' $API/acme/connections/snow-de/authorize   # SSO Snowflake : Atlas ouvre le navigateur, {authorize_url: null}
curl -H "$H" -X PUT -H "$J" -d '{"user":"svc_es","private_key_file":"/chemin/rsa_key.p8","passphrase":"…"}' $API/acme/connections/snow-es/key-pair   # paire de clés
curl -H "$H" -X PUT -H "$J" -d '{"access_point":{…},"user":"…","private_key_file":"…"}' $API/acme/access-point-draft/key-pair   # brouillon par paire de clés
```

Chaque point d'accès de la liste porte aussi `owner_name` (nom du propriétaire d'après la gouvernance) et `supported` (Databricks, Snowflake, BigQuery et REST), `auth_mode` (`oauth`, `sso` ou `keypair`), et pour Snowflake `login` et `private_key_file`. Les routes `access-point-draft` valident le point d'accès comme une déclaration (`invalid_access_point`, `platform_not_allowed`, 409 `access_point_exists`, `platform_not_supported`) et n'écrivent rien dans le dépôt ; le token obtenu est rangé sous `<espace>/<identifiant>` et sert dès la fusion de la proposition (plan 0016, ADR 0020). `uv run python tests/connections/fake_databricks.py 8796` lance seul le faux Databricks des tests.

L'OAuth utilise par défaut le client `databricks-cli`, dont la redirection est `http://localhost:8020` : le port doit être libre pendant la connexion (`oauth_port_busy` sinon). `oauth_client_id` et `oauth_redirect_port` se règlent par point d'accès. Sans trousseau utilisable, la réponse est `vault_unavailable` : Atlas ne range rien ailleurs. `ATLAS_VAULT=memory` remplace le trousseau par un coffre en mémoire du processus, pour les tests et les démonstrations. La recette réelle sur SQL warehouse, compatible Free Edition et hors CI, se trouve dans `tests/test_databricks_real.py`. Elle demande `ATLAS_DATABRICKS_HOST`, `ATLAS_DATABRICKS_WAREHOUSE` et `ATLAS_DATABRICKS_TOKEN` ; `ATLAS_DATABRICKS_CATALOG` est facultatif (défaut : `atlas_recette`). Un jeton OAuth court peut être obtenu avec `databricks auth token --profile <profil> | jq -r .access_token`. Lancer `uv run pytest -m databricks`. Voir `docs/plans/0008-*.md` et l'ADR 0011. Avec les mêmes variables, `app/e2e/comparaison-databricks-reelle.spec.ts` compare nordis-fr depuis l'écran sur ce warehouse (ADR 0075). `uv run python tests/databricks_recette.py load|drop <état.json>` y charge puis retire les données de nordis-fr, dans les tables exactes des documents (`gold.finance.*`). Le catalogue `gold` n'est supprimé que si ce passage l'a créé. Le chargement est partagé avec la sonde.

BigQuery (plan 0037, ADR 0079). Le point déclare `oauth_client_id` ; `POST …/connections/{ap}/authorize` accepte `{"client_secret":"…"}` et `POST …/access-point-draft/authorize` accepte ce même champ avec `access_point`. Après une connexion réussie, le secret reste au coffre et peut être réemployé pour le même hôte et le même client ; si le client change, il faut saisir son secret. Les résumés BigQuery exposent `auth_mode: oauth` et `client_secret_known`, jamais le secret. Les erreurs `oauth_client_required` et `client_secret_required` valent 422 ; un token personnel est refusé (`wrong_auth_mode`). Les routes de statut, annulation, test et révocation sont les mêmes que pour Databricks.

Snowflake (plan 0018, ADR 0022). Un point d'accès déclare `account` (requis si l'hôte n'est pas en `*.snowflakecomputing.com`), `warehouse`, `role` et `auth` (`sso` par défaut, ou `keypair`). En SSO, `POST …/authorize` prend l'identifiant Snowflake et le connecteur ouvre lui-même le navigateur : l'état se relit par `…/status`, comme pour l'OAuth. Les jetons de session vont au coffre ; à défaut, la session ne vit qu'en mémoire du serveur. Par paire de clés, `PUT …/key-pair` lit la clé avant de ranger quoi que ce soit (422 `key_file_unreadable`, `invalid_key_file`, `passphrase_required`, `passphrase_unexpected`, `wrong_passphrase`). La passphrase va au coffre ; l'identifiant et le chemin de la clé vont au registre local `<données>/logins.json`, et la clé n'est jamais copiée. Le connecteur n'écrit aucun cache de jeton sur le poste. `uv run python tests/connections/fake_snowflake.py 8794 [dossier]` lance seul le faux Snowflake des tests : le SSO y accepte tout identifiant, et avec un dossier il y écrit la clé de démonstration `svc_es.p8` (passphrase `demo-snowflake`). Côté Atlas, `SF_TEST_BROWSER_OPENER=noop` empêche l'ouverture du navigateur. Le test réel ne tourne qu'avec `ATLAS_SNOWFLAKE_HOST`, `ATLAS_SNOWFLAKE_USER` et `ATLAS_SNOWFLAKE_WAREHOUSE`. Avec `ATLAS_SNOWFLAKE_KEY_FILE` (et `ATLAS_SNOWFLAKE_PASSPHRASE`), il se connecte par paire de clés ; sinon, par le SSO dans le navigateur : `uv run pytest -m snowflake`. Le binaire figé s'authentifie et exécute contre le faux Snowflake (voir « Binaire figé » ci-dessous).

Comparaisons chiffrées (plan 0009). Tout est préparé avant la première requête : un accès manquant répond 409 `needs_auth` avec la liste des points d'accès, sans rien exécuter. `ATLAS_COMPARE_DATA=<dossier>` fait tourner les comparaisons du serveur en local dans DuckDB, sans point d'accès ni coffre, pour les tests et les démonstrations :

```sh
curl -H "$H" -H "$J" -d '{"kpi_id":"revenu-net","variants":["nordis-de","nordis-fr"],"scope_id":"fy2026-mois-entite"}' $API/acme/comparisons   # 202 {id, status, alerts}
curl -H "$H" -H "$J" -d '{"kpi_id":"revenu-net","variants":["nordis-de"],"scope":{"period":{"calendar_period":"FY2026_Q4"},"granularity":["entite"]},"tolerance":2}' $API/acme/comparisons
curl -H "$H" $API/acme/comparisons/1                                  # progression, puis exécutions, synthèses, cellules
curl -H "$H" -X POST $API/acme/comparisons/1/cancel                   # 409 not_running si elle est terminée
curl -H "$H" "$API/acme/comparisons?kpi=revenu-net&limit=20"          # historique, sans les cellules
curl -H "$H" "$API/acme/comparisons/matrix?domain=finance"            # dernier résultat par KPI × déclinaison
curl -H "$H" "$API/acme/comparisons/setup?kpi=revenu-net"              # écran 10.5 : déclinaisons (plateforme, unavailable), scopes et granularités, tolérances
curl -H "$H" -H "$J" -d '{"kpi_id":"revenu-net","variants":["nordis-de"],"scope_id":"fy2026-mois-entite"}' $API/acme/comparisons/preview   # alertes, plans, accès manquants ; rien n'est exécuté
curl -H "$H" $API/acme/documents/revenu-net--nordis-de/canonical-diff  # deux graphes disposés et diff au canonique ; 422 not_a_variant sinon
```

Tolérance : celle de la requête, sinon celle du KPI, sinon `tolerance.percent` de `governance.yaml`, sinon 1 %. Statuts : `running`, `done`, `partial`, `failed`, `cancelled`, et `interrupted` pour une comparaison restée en cours après l'arrêt du serveur. Si le verrou de création reste pris plus d'une seconde, `GET …/comparisons/{id}` rend `running` sans progression ; l'écran relit ensuite l'état. La colonne Convergence du catalogue en découle : `never_compared`, `converged`, `divergences:n` (écart sur une surcharge) ou `candidates:n` (écart sur une déclinaison from scratch seulement, ADR 0015).

## Binaire figé (plan 0019, ADR 0023)

Le sidecar figé se construit avec `scripts/build-sidecar.sh`. Les options de PyInstaller sont dans `skifer-atlas-server.spec`. Tout module importé à la demande doit figurer à deux endroits : dans le spec (import caché ou `collect_all`) et dans `skifer_atlas.selftest.DYNAMIC_MODULES`.

`GET /api/_selftest` est protégée par le token. Elle :
- importe chacun de ces modules et le backend keyring de l'OS ;
- extrait une requête de fixture depuis Databricks et Snowflake, et la compile vers les deux dialectes ;
- l'exécute sous DuckDB ;
- vérifie `zoneinfo` ;
- vérifie hors réseau la couche TLS de Fabric : pyOpenSSL, certificats certifi et validation d’un certificat X.509 généré en mémoire.

Elle rend `ok`, `version`, `frozen`, `modules` et `checks`. La présence de git est rapportée mais ne compte pas dans `ok`.

`ATLAS_PARENT_PID` est posé par Tauri : le serveur s'arrête dans la seconde où ce processus disparaît, au plus tard 5 s après. Le chargeur PyInstaller tué seul ne suffisait pas à arrêter l'interpréteur.

`uv run pytest -m sidecar` lance les tests sur le binaire construit, ignorés sans binaire :
- fumée et `_selftest` ;
- refus sans token ;
- hors ligne, sous `sandbox-exec` sous macOS : espace local, catalogue, compilation ;
- arrêt quand l'app disparaît ;
- Snowflake ;
- taille sous 200 Mo.

`tests/test_release.py` couvre la même chose sans binaire : version unique, `_selftest`, lifeline.

## Points d'accès REST

Plan 0036, ADR 0050–0054. Les sources des documents restent en `platform: duckdb` ;
le point d'accès décide de l'exécution. Déclarer `rest` dans `allowed_platforms` de
`governance.yaml`, puis écrire et versionner ces deux fichiers dans le dépôt de l'espace.
Ils ne passent pas par les propositions ni par l'écran Connexions.

`rest_access_points.yaml` (séparé du registre historique, qui reste lisible sans REST) :

```yaml
schema_version: 1
access_points:
  - id: api-exemple
    platform: rest
    host: api.exemple.test
    http_path: /v1
    owner: exemple.owner
    entity: exemple
    key_in: query
    key_name: apikey
    calls_per_minute: 60
    bytes_per_day: 500000000
```

HTTPS est obligatoire ; seul un faux serveur sur `localhost` ou `127.0.0.1` peut
utiliser HTTP (port 1024–65535). Aucun suivi de redirection ; une pagination ne quitte
jamais l'origine et le chemin de base. Pour une clé en en-tête : `key_in: header`,
`key_name: Authorization`, `key_prefix: "Bearer "`. Aucune valeur de clé dans le YAML.
Chaque appel a une échéance globale de 30 s (connexion, en-têtes et corps) : au-delà,
`rest_timeout`, sans nouvel essai. Pendant la résolution DNS, l'ouverture et la lecture
des en-têtes, l'appel bloqué ne peut pas être interrompu : il se termine en arrière-plan
quand le système le rend.

`rest_datasets.yaml` associe chaque table logique à son appel et à ses colonnes :

```yaml
schema_version: 1
datasets:
  - table: marche.prix.cours_jour
    access_point: api-exemple
    path: /historique
    params: {interval: 1d}
    window: {from_param: from, to_param: to, format: "%Y-%m-%d"}
    perimeter: {param: symbol, column: symbol, mode: each, required: true}
    rows_path: results
    error_keys: [error, message]
    pagination: {kind: next_url, next_path: next_url, max_pages: 20}
    columns:
      - {name: symbol, from: symbol, type: string}
      - {name: trade_date, from: t, type: date, format: "%Y-%m-%d"}
      - {name: close, from: c, type: double}
```

Sans pagination, omettre `pagination` ; une liste à la racine se déclare avec
`rows_path: ""`. Les chemins de champs utilisent des points et acceptent les indices de
liste. `epoch_s`/`epoch_ms` sont admis pour les dates ; les horodatages sans fuseau
utilisent `timezone` (UTC par défaut), puis sont stockés en UTC. Un périmètre exigé
mais vide est refusé avant tout appel. Pour passer plusieurs valeurs en un appel,
utiliser `mode: list` (séparées par des virgules).

`atlas rest-key <espace> <point>` lit uniquement l'entrée standard (invite masquée
sur un terminal) et range la clé dans le coffre personnel, liée à l'hôte. Aucun
argument ni route d'API pour sa valeur. Si le trousseau est indisponible seulement,
Atlas lit `ATLAS_REST_KEY_<ID>` : majuscules, traits d'union remplacés par des
soulignés (`api-exemple` → `ATLAS_REST_KEY_API_EXEMPLE`). Un coffre disponible sans
entrée ne déclenche pas ce repli. La variable n'est jamais recopiée ailleurs.

`atlas compare <espace> <kpi> --variants <entités> --scope <scope> [--refresh]`
charge les tables dans DuckDB. Les deux côtés partagent le chargement. La sortie
texte indique les appels, octets, cache et source de clé ; JSON ajoute `rest` sans
modifier le résultat de l'API. Les fichiers locaux (`--duckdb-data` ou
`ATLAS_COMPARE_DATA`) gardent la priorité et ne déclenchent aucun appel REST.

**Changement de comportement (plan 0036, F3)** : la CLI lit désormais
`ATLAS_COMPARE_DATA` pour tous les espaces, même sans point REST. Une variable
restée définie remplace donc aussi une exécution distante historique par les
fichiers locaux ; la retirer pour revenir aux points d'accès. `--duckdb-data`
reste prioritaire sur cette variable.

Le cache Parquet et ses métadonnées sont dans les données personnelles de l'espace,
jamais dans son clone : fenêtres passées immuables, fenêtre courante ou jeu sans
fenêtre provisoire pendant 15 minutes. Une entrée encore provisoire est relue
une fois après la clôture UTC de sa fenêtre, même si les 15 minutes ne sont pas
écoulées ; seule cette réponse finale devient immuable (F1). `--refresh` refait chaque clé une seule fois
par comparaison. Il n'y a pas de purge automatique dans ce plan.

Deux sources d'une même table portant des périmètres distincts sont refusées
avant l'exécution REST (`rest_perimeter_conflict`, F2), sans appel ni historique
de comparaison. Le chargement d'une union de périmètres est hors de ce plan.

Les budgets refusent avant chaque page ou nouvel essai, sans attendre. Le budget
d'appels glisse sur 60 secondes, par processus ; celui d'octets porte sur le jour UTC.
L'appel qui dépasse le budget d'octets a lieu, le suivant est refusé. Le registre
`rest.usage` dans `atlas.duckdb` survit à la reconstruction de l'index et ignore `--db`.
`atlas rest-usage <espace> [--point <id>] [--day AAAA-MM-JJ] [--format json]` le lit.
Un 429 peut être retenté une seule fois avec `Retry-After` ≤ 60 secondes ; chaque
tentative et chaque échec sont comptés. Aucune URL ni réponse fournisseur n'est
restituée dans les erreurs. Le test réel `pytest -m rest` est ignoré sans
`ATLAS_REST_TEST_ORIGIN`, `ATLAS_REST_TEST_PATH` et `ATLAS_REST_TEST_KEY` ; les autres
tests n'utilisent que des serveurs en boucle locale et des clés créées à l'exécution.

Les connexions HTTPS utilisent le magasin de certificats du système, y compris les autorités d'un proxy d'entreprise installées sur le poste.

## Métriques et complétude d’un KPI

Le canonique peut déclarer deux blocs que ses déclinaisons héritent intégralement.

```yaml
metrics:
  - name: revenu_net
    unit: currency
    additivity: additive
    multi_entity: union_rows
completeness: {rows_per_entity_period: 1, threshold: 1.0, delay: P3D}
```

`name` désigne la cible d’une mesure de l’agrégat de sortie. `atlas check` signale
une mesure sans déclaration en info et refuse un nom inconnu ou répété.
Les unités admises sont `currency`, `count`, `ratio` et `quantity`. L’additivité vaut
`additive`, `semi_additive` ou `non_additive`. Seule une métrique `semi_additive`
déclare `non_additive_dimensions`, une liste obligatoire de colonnes de sortie,
non vide et sans doublon. Le mode `union_rows` conserve le grain entité.
`combine_results` permet de combiner les résultats des entités.

La devise vient de `semantics.currency` après application des surcharges de l’entité.
Une conversion facultative se déclare dans la métrique, par exemple
`currency_conversion: {to: EUR, rate_relation: finance.taux, rate_date: period_end}`.
`to` contient trois lettres majuscules et `rate_date` vaut `period_end` ou `transaction_date`.

Dans `completeness`, `rows_per_entity_period` donne le nombre entier de lignes
attendues par couple entité/période (au moins une). `threshold` fixe la fraction
exigée, strictement positive et au plus égale à 1. `delay` exprime le délai en
jours ou heures entiers, par exemple `P3D`, `PT6H` ou `P1DT12H`.
Le diff de versions classe une modification de ces blocs comme critique.
`atlas check` avertit avec `calendar_key_not_sql_identifier` si une ancienne clé
de calendrier doit être renommée pour l’export.
