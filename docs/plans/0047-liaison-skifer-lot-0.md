# Plan 0047 — Liaison Skifer, lot 0 : moteur 4.2, pas de troncature au calendrier civil, garde SQL prouvé

> **Bloquant pour le point 2** — décision produit attendue (voir « Question ouverte »). Les
> points 1 et 3 n'en dépendent pas et avancent seuls.

## Objectif
Atlas tourne sur le moteur Skifer 4.2, refuse un découpage temporel que son calendrier fiscal ne
définit pas au lieu de le tronquer au calendrier civil, et prouve emplacement par emplacement que
le garde de l'ADR 0074 couvre toute expression SQL du modèle.

## Contexte
Lot 0 (« remise d'aplomb ») du Plan 51 du moteur, *Liaison Atlas ↔ Skifer*
(`skifer/docs/roadmap/51_atlas_liaison_plan.md`, §7, points 51.0 à 51.2). Ce plan fixe le détail
côté Atlas ; le Plan 51 fixe le but et l'ordre. Les trois points sont indépendants entre eux et
des points du moteur déjà livrés (51.3, 51.5, 51.7, 51.8). Le lot suivant côté Atlas est le
premier export réel (51.6), qui dépend du point 1 et du format de calendrier du moteur (D1).

## Périmètre
**Dedans** : épinglage du moteur, test des imports du moteur, rejeu de la fixture de
skifer-atlas#270 ; refus du découpage non défini par le calendrier (`check` et compilation) ;
inventaire et tests du garde SQL par emplacement.
**Dehors** : l'export `atlas export` (51.6) ; la publication d'une sortie Groupe (côté moteur,
51.8) ; tout changement du sens d'un KPI existant hors de ce que liste le point 2.

## Découpage
Un point = une PR, fusionnée sur une CI verte avant d'ouvrir la suivante.

| Point | Plan 51 | Objet | Taille |
|---|---|---|---|
| 1 | 51.0 | Moteur Skifer `v4.2.0`, imports du moteur identifiés par un test, #270 rejouée | S |
| 2 | 51.1 | Refus du découpage qu'un calendrier fiscal ne définit pas | S (hypothèse A : M) |
| 3 | 51.2 | Garde SQL : un test par emplacement, emplacement non couvert couvert ou refusé | S |

## Références
Plan 51 du moteur §3 (décisions 2 et 3 : le sens se décide dans Atlas, le calendrier fiscal
aussi), §5 D1, §7 ; ADR 0003 (modèle développé dans Atlas puis remonté, épinglage du moteur) ;
ADR 0074 (racine des expressions SQL) ; plan 0007 (calendriers) ; plan 0021 (écarts de
compilation) ; issues #226 et #270.

## Spécification

### Point 1 — Monter Atlas sur Skifer 4.2
- `core/pyproject.toml` : `[tool.uv.sources] skifer` passe de `rev = "v4.0.0"` à `rev = "v4.2.0"` ;
  `uv.lock` régénéré. Rien d'autre ne change : entre `v4.0.0` et `v4.2.0`, ni
  `skifer/core/op_catalog.py` ni `skifer/analyzer/frontends.py` n'ont changé (vérifié par
  `git diff v4.0.0 v4.2.0` dans le moteur).
- Atlas n'importe que deux modules du moteur : `skifer.core.op_catalog` (`editor.py`,
  `model/nodes.py`) et `skifer.analyzer.frontends` (`extract/parse.py`). Un test le prouve sur
  le source par analyse AST, vérifie que ces deux modules sont exactement ceux que l'autotest du
  binaire figé importe (`selftest.DYNAMIC_MODULES`), et qu'ils s'importent sans `pyspark` dans
  un processus neuf. Ajouter un import du moteur sans l'ajouter à l'autotest fait échouer le test.
- Rejeu de la fixture de #270 (hors dépôt : l'accord de son auteur porte sur les tests du
  moteur, point 51.4) : `atlas validate`, `atlas check` et `atlas run --data` avec skifer 4.2.0
  rendent les valeurs de `expected.json`.

### Point 2 — Pas de troncature au calendrier civil
Constat rejoué : sur un calendrier fiscal à trimestres alignés sur les mois, un nœud `temporal`
`period` au grain `month` compile sans erreur et produit `DATE_TRUNC('MONTH', …)`, c'est-à-dire
un mois **civil** (`compile/builder.py`, `_period`, branche `else`). `atlas check` ne dit rien.

Règle :
- Un nœud `period` sur un calendrier autre que `civil` doit demander un grain que ce calendrier
  **définit**. Le grain `day` reste admis : il ne tronque rien.
- Sinon, refus avec le code `calendar_grain_unsupported`, le nœud et le grain manquant, à
  `atlas check` (le calendrier est lu dans `calendars/` de l'espace) **et** à la compilation.
- Aucun document valide ne change de verdict sans être listé dans la PR.

Mesure de l'impact sur le dépôt (14 décembre 2026) : **six documents de la démo Nordis changent
de verdict** — `kpis/revenu-net.yaml`, `kpis/marge-brute.yaml`, `kpis/panier-moyen.yaml`,
`kpis/taux-de-service.yaml`, `variants/revenu-net/nordis-fr.yaml`,
`variants/revenu-net/nordis-es.yaml`. Tous déclarent `grain: month` (`mois_fiscal`) sur
`fiscal-nordis`, calendrier à quatre trimestres. Leur résultat actuel est le mois civil.

### Question ouverte (décision produit, bloque le point 2)
Que deviennent les six documents de la démo ?

| Option | Effet | Coût |
|---|---|---|
| **A (recommandée)** — Atlas adopte le format de calendrier du moteur (D1 du Plan 51) : `grains` déclarés, `timezone`, et par période `grain` et `value` ; contiguïté par grain. `fiscal-nordis.yaml` déclare ses douze mois fiscaux en plus des quatre trimestres. | Les six documents restent valides et rendent les mêmes chiffres (les mois fiscaux de Nordis coïncident avec les mois civils) ; le mois devient une définition explicite d'Atlas, plus une coïncidence. Le format est celui que l'export 51.6 devra écrire. | M au lieu de S : `compile/calendar.py` multi-grain, contrôle de contiguïté par grain, rétrocompatibilité des calendriers à un grain. |
| B — Les six documents passent à `grain: quarter`. | Les chiffres de la démo changent (trimestres au lieu de mois), écrans et recettes à reprendre. | S, mais régression visible de la démo. |
| C — Refus seul ; les six documents deviennent invalides jusqu'à décision. | La démo ne compile plus. | S, inacceptable en l'état. |

Hypothèse de travail par défaut : **A**. Un ADR consigne la décision avant le code.

### Point 3 — Garde SQL prouvé emplacement par emplacement
Question restée ouverte après #226 : le garde qui refuse une expression qui n'est pas du SQL
couvre les conditions ; couvre-t-il `metrics` et `having` ? L'ADR 0074 répond oui pour
`compute.expr`, `metric_op.metrics[].expr` et les conditions `{expr: …}` de `filter` et
`having`, et pour le cadre temporel.
- Rejouer le constat de #226 (bloc Python en repli `Command`, `DROP TABLE`, `SELECT` en racine)
  sur **chaque** emplacement du modèle où une chaîne atteint SQLGlot. L'inventaire se fait sur
  le code (appels de `parse_sql`, `sqlglot.parse_one`, `exp.maybe_parse` et équivalents sous
  `core/src/skifer_atlas/`), pas sur la liste de l'ADR.
- Chaque emplacement a son test de refus par la validation (`invalid_value`) et un témoin
  accepté. Un emplacement non couvert est soit couvert par le validateur commun, soit refusé par
  construction (type qui n'admet pas d'expression), avec son test.
- La PR contient le tableau emplacement → garde → test, et le résultat de la mutation (garde
  retiré : chaque test de refus échoue).

## Critères d'acceptation
1. La CI d'Atlas passe sur `skifer` `v4.2.0` ; le test des imports du moteur échoue si un import
   du moteur est ajouté sans l'autotest (vérifié par mutation).
2. La fixture de #270 rejoue ses valeurs sur 4.2.0.
3. (Point 2, après décision) le cas `month` sur `fiscal-nordis` est refusé à `check` et à la
   compilation avec le nœud et le grain ; la liste des documents qui changent de verdict est
   dans la PR et correspond à la mesure.
4. (Point 3) chaque emplacement inventorié a un test de refus et un témoin ; la mutation fait
   échouer tous les tests de refus.

## Tests
Point 1 : `core/tests/test_dependance_skifer.py` ; suite complète. Point 2 : tests de
compilation et de `check` sur un calendrier à trimestres, au grain `day` admis, et selon la
décision, sur un calendrier multi-grain. Point 3 : tests du modèle, de la CLI et de l'API
éditeur par emplacement.

## Dépendances
Plans 0002, 0007. Moteur Skifer `v4.2.0`.

## Estimation
Points 1 et 3 : S. Point 2 : S en option B ou C, M en option A ; l'incertitude tient à la
rétrocompatibilité des calendriers à un grain et aux écrans qui affichent un calendrier.

## Mise en œuvre

### Point 1 (14 décembre 2026)
- Épinglage `v4.2.0`, `uv.lock` : `skifer v4.0.0 (ffbf8f40) -> v4.2.0 (e2e36b74)`.
- `core/tests/test_dependance_skifer.py` : trois tests ; un `from skifer.core.ir import *`
  ajouté dans `paths.py` fait échouer le premier.
- Rejeu de #270 avec skifer 4.2.0 : `atlas validate` valide, `atlas check` 0 erreur,
  0 avertissement, 0 info, `atlas run --data` égal à `expected.json` les deux jours
  (3,667 / 3 et 6,333 / 3).

### Point 3 (14 décembre 2026)

Le rejeu utilise les versions verrouillées sur cette branche (Skifer 4.0.0 et SQLGlot 30.26.0).
Le KPI, le concept doté d'un graphe et la variante `from_scratch` portent leurs nœuds sous
`graph.nodes[]`. La variante `override` utilise le même type `Node` sous `overrides[].replace`.
Dans le tableau, le type du nœud précède le champ YAML relatif à ces deux chemins.
`nodes._parse_sql` appelle `functions.parse_sql`, qui appelle `sqlglot.parse_one` en dialecte neutre.

| Type de nœud et champ YAML | Fonction qui analyse le champ | Garde à la validation | Tests du modèle, témoin accepté et API éditeur |
|---|---|---|---|
| `compute` · `expr` | `_check_computation → _parse_sql` | Racine `exp.Condition` | `test_non_expression_sql_root_is_refused[compute]`, `test_sql_expression_roots_are_accepted`, `test_non_expression_sql_is_reported_by_editor`. La CLI couvre `validate` et `check` dans `test_expression_validation_and_check`. |
| `metric_op` · `metrics[].expr` | `_check_computation → _parse_sql` | Racine `exp.Condition` | `test_non_expression_sql_root_is_refused[metric_op]`, `test_minimal_node_is_valid[metric_op]`, `test_editor_reports_sql_field`. |
| `filter` · `condition.expr` | `ExprCondition.expr → _check_sql → _parse_sql` | Racine `exp.Condition` | `test_non_expression_sql_root_is_refused[filter]`, `test_filter_accepts_sql_expression`, `test_editor_reports_sql_field`. |
| `aggregate` · `having[].expr` | `ExprCondition.expr → _check_sql → _parse_sql` | Racine `exp.Condition` | `test_non_expression_sql_root_is_refused[having]`, `test_having_accepts_sql_expression`, `test_editor_reports_sql_field`. |
| `temporal` (`window`) · `frame` | `Window._valid_frame → _parse_sql` dans `SUM(x) OVER (ORDER BY y …)` | Syntaxe de la fenêtre (seule étape atteinte par les trois chaînes de #226, prouvée par les nouveaux tests), puis racine `exp.Condition` et exigence d'une `Window` avec `spec` (prouvées par `test_invalid_window_frame_is_node_error`, inchangé) | `test_window_frame_refuses_statement`, `test_temporal_operations` (cadre `ROWS BETWEEN …`), `test_invalid_window_frame_is_node_error` (API). |

`test_sql_fields_in_concept_and_variants` rejoue les cinq lignes dans un concept et dans les deux
modes de variante. Il vérifie chaque chemin d'erreur, ainsi qu'un témoin valide au même endroit.
`test_editor_reports_sql_in_override` vérifie le chemin de remplacement renvoyé par l'API.
Pour les quatre expressions libres, le bloc Python, `DROP TABLE ventes` et `SELECT 1` ont pour
racines `Command`, `Drop` et `Select`. Tous rendent `invalid_value` avec le message
« Cette expression n'est pas une expression SQL. ». Dans `frame`, les trois chaînes provoquent
une erreur de syntaxe dans l'enveloppe et rendent `invalid_value` (« Expression SQL illisible… »).

Le compilateur transmet aussi des chaînes aux constructeurs SQLGlot. Le tableau suivant donne
les chemins qui fournissent les noms et les conditions simples. Pour chacun des 24 chemins testés,
`test_typed_sql_fields_refuse_statement` valide le document témoin puis remplace une seule
valeur par chacune des trois entrées. `test_editor_reports_typed_sql_fields` vérifie le chemin
et le code correspondants via `/editor/check`.

| Champs YAML | Fonction qui les utilise | Garde |
|---|---|---|
| `source.table` | `_Unit._source → exp.to_table` | `TABLE_PATTERN` impose deux ou trois identifiants qualifiés. |
| `aggregate.group_by[]`, `metric_op.aggregate.group_by[]`, `join.keys[][]`, `scopes[].granularity[]` | `_aggregate`, `_metric_op`, `cardinality.duplicates` et, après `apply_granularity`, `exp.select` et `group_by` | `ColumnName` |
| `source.columns[].name`, `union.columns[].name`, `compute.column`, `temporal.target`, `aggregate.measures[][1]`, `metric_op.metrics[].name`, `metric_op.aggregate.measures[][1]`, `kpi_ref.columns[]` | Projection des noms du schéma propagé par `exp.select`, notamment dans `compile_document` | `ColumnName` |
| `id`, `inputs[]`, `join.inputs.left`, `join.inputs.right`, `graph.output`, `kpi_ref.kpi` | `_Unit.name` et préfixe de `_kpi_ref` pour les noms de CTE transmis à `from_`, `to_table` et `with_` | `NodeId`, et `Slug` pour le KPI référencé |
| `filter.condition` et `aggregate.having[]` sous forme texte, `scopes[].perimeter[]` | `_check_condition_text`, puis `_Unit.condition → _predicate` construit l'AST à partir de la colonne, de l'opérateur et des littéraux | Grammaire Skifer `colonne:opérateur[:valeur]` |

La propagation (`model/columns.py`), la normalisation (`normalized_sql`), le diff
(`_sql_columns`, `_rename_sql`, `_canonical_tree`) et la compilation (`_Unit.expression`,
`_metric_op`, `_window`) relisent les champs déjà validés. Les formats de date, fuseaux et
valeurs de filtre entrent dans des nœuds d'AST comme littéraux. `builder.reparse`,
`editor._cte_sql` et `FabricConnector.run_aggregate` relisent des requêtes complètes.

Une implémentation est un fichier `implementations/<kpi>/<entité>/<plateforme>.sql`.
`sheet.extract_implementation` passe par `extract.parse.read_statements`, qui appelle
`sqlglot.parse_one` par instruction dans le dialecte de la plateforme. Lors du rejeu en
Databricks et Snowflake, le bloc Python et le `DROP` donnent le résidu `unsupported_statement`.
`SELECT 1` produit un brouillon `needs_curation` pour un SELECT sans FROM. Le brouillon passe
ensuite par le modèle Atlas. Le parcours de fichier est couvert par `test_extract_implementation`
et le tri des instructions par `test_other_statements_get_no_draft`.

**Mutation.** En retirant uniquement le test de racine `exp.Condition` de `nodes._parse_sql`,
les **83 cas qui exigent son refus échouent**. Le modèle en compte 40 sur le KPI
(4 champs × 10 racines) et 36 sur le concept et les variantes (3 formes × 4 champs × 3 racines).
S'y ajoutent les 2 refus CLI et les 5 refus de l'éditeur (4 champs et un remplacement).
Les 62 autres cas de la sélection passent, dont les 12 refus syntaxiques de `frame` au modèle
(4 formes × 3 entrées) et les contrôles de champs typés. Ils exercent des contraintes
indépendantes du test de racine. Le garde a été rétabli à l'identique.

Relecture (`claude -p`, sonnet, sans outil) : ACCEPT_WITH_FIXES. Retenu : la ligne `frame` du tableau
distingue l'étape syntaxique, seule exercée par les chaînes de #226, de l'étape racine ; le cas
`"SELECT total FROM ventes"` de `test_nodes.py` est remplacé par `"SELECT 1"` de `ISSUE_ROOTS`
(même racine `Select`) ; la mutation ci-dessus est une manipulation manuelle, non rejouée par la CI.
Écarté avec preuve : le mode `override` est bien exercé (`revenu-net--nordis-de.yaml` porte
`mode: override` et fait partie du paramétrage).
