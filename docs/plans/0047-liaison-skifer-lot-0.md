# Plan 0047 — Liaison Skifer, lot 0 : moteur 4.2, pas de troncature au calendrier civil, garde SQL prouvé

> **Point 2 débloqué le 14 décembre 2026** : le propriétaire retient l'option A (voir « Question
> ouverte » et ADR 0098).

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

**Décision (14 décembre 2026)** : option A, consignée dans l'ADR 0098 (format, règle,
compilation par grain, démo et import futur du parseur du moteur).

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
