# Étape 2 — Périmètre et réagrégation

| | |
|---|---|
| **Projets concernés** | Atlas (l'essentiel). Skifer : un point, selon une décision |
| **Dépend de** | Étape 1 |
| **Taille** | M |
| **Statut** | Proposé le 8 décembre 2026, non shapé |
| **Origine** | Idéation en binôme, rang 2. Le mécanisme proposé d'abord par Claude (traduire le périmètre en `row_policy`) a été rejeté en contre-revue |
| **Contre-revue** | Codex (`gpt-6.2-astra`), 8 décembre 2026 : corrections intégrées |

## Objectif

Un lecteur du KPI exporté obtient les lignes de la bonne entité et seulement les sommes que le référent a autorisées.

## Constats

- **Atlas ne sait pas encore ce qui se somme.** Il connaît la fonction d'agrégation et l'ordre du calcul (`metric_op` porte `order: aggregate_first | rows_first`, `core/src/skifer_atlas/model/nodes.py`), mais une mesure est un triplet sans déclaration de réagrégation. La saisie par le référent est nécessaire ; l'étape 1 en livre le champ minimal.
- **`sum` ne suffit pas.** Deux effectifs mensuels sont chacun des sommes sans être sommables entre mois. Le moteur a le vocabulaire : `additive`, `semi_additive`, `non_additive`, `non_additive_dimensions`.
- **Le moteur ne protège pas le grain d'une mesure non sommable.** `non_additive` est refusé à travers une jointure, pas sur le modèle seul à un grain plus grossier (`skifer: src/skifer/semantic/planner.py`, ligne 382).
- **Périmètre.** Depuis la 0.2.6, une entité peut déclarer `perimeter: [entite:equals:DE]` dans `atlas.yaml` (ADR 0092). En comparaison, il s'ajoute à celui du scope et s'applique aux sources dont le `binding` rattache la colonne à l'attribut (`compile/scope.py`, `perimeter_filters`). Il est facultatif. L'identifiant d'une entité, seul, n'isole aucune ligne.
- **Ce n'est pas une règle de lecture.** La `row_policy` du moteur lie une colonne à un attribut de l'identité du **lecteur**. Un modèle sans `row_policy` n'est pas filtré. Le périmètre d'une entité décrit des lignes, pas des droits.

## Ce qu'il faut faire dans Atlas

### A2.1 — Saisir la réagrégation à l'écran

Un champ sur la fiche KPI ou dans l'éditeur, à maquetter dans `docs/design/screens/` avant tout développement. Changer la déclaration crée une nouvelle version du KPI, par une proposition.

### A2.2 — Exporter les mesures sommables sous condition

Une mesure `semi_additive` s'exporte avec ses dimensions non sommables (`non_additive_dimensions`). Le moteur refuse alors une requête qui ne fixe pas ces dimensions.

### A2.3 — Porter le périmètre dans la vue exportée

- `atlas export --entity <id>` calcule le canonique sur les lignes de l'entité : son périmètre est appliqué aux sources liées, **avant** l'agrégation, par le même chemin que la comparaison.
- Le périmètre d'un scope de comparaison n'est jamais exporté : il est temporaire.
- La provenance (`metadata`) nomme l'entité et son périmètre.
- **Une entité sans périmètre, sur des sources partagées, n'est pas exportable comme entité.** L'export est refusé, ou présenté comme une sortie Groupe. Un export non filtré ne porte jamais le nom d'une seule entité.

## Ce qu'il faut faire dans Skifer

### S2.1 — Selon la décision 1 : protéger le grain d'une mesure non sommable

Si les mesures `non_additive` doivent être exportables, le planner doit refuser une requête qui regroupe à un grain plus grossier que celui du modèle. Sinon, rien à faire dans le moteur, et Atlas refuse ces exports.

### S2.2 — Prouver les refus sur un export réel

Dans le test de contrat : une mesure `semi_additive` interrogée sans dimension fixée est refusée avant tout SQL ; une mesure `additive` passe. Ces comportements existent ; il s'agit de les prouver sur un export d'Atlas.

## Décisions à prendre

1. **Les mesures non sommables.** Recommandation : Atlas refuse de les exporter dans un premier temps. C'est le chemin le plus court, et aucun total faux ne peut sortir. Faire protéger le grain par le moteur (S2.1) est la voie complète, à ouvrir quand un KPI réel la demande.
2. **Qui a le droit de lire une sortie Groupe.** Le propriétaire n'a pas d'avis pour l'instant. L'étape avance sans : elle livre un périmètre fixe par entité. Une politique par lecteur est une décision distincte, à prendre avant l'étape 6.

## Terminé quand

- Deux entités à périmètre déclaré sur le même accès Groupe : l'export de l'une ne contient aucune ligne de l'autre. Le test place une ligne sentinelle dans l'autre filiale.
- Une entité sans périmètre sur des sources partagées n'est pas exportée sous son nom.
- Une mesure sommable sous condition est refusée par le moteur quand la dimension n'est pas fixée, sur un export réel.

## Dehors

- Traduire le périmètre en `row_policy`.
- Les droits de lecture.
- Les opérations entre métriques (`metric_op` : ratio, différence). L'étape 1 refuse toute sortie qui n'est pas un `aggregate` ; exporter les composants d'un ratio est une extension à nommer à part, avec les colonnes requises.
- L'export d'une déclinaison.

## Risques

- Alourdir chaque fiche KPI d'une question de plus. Elle n'est posée qu'au moment d'exporter.
- Une colonne filtrée par le périmètre peut disparaître de la sortie : le filtre doit rester dans la vue, il ne peut pas être reporté sur le modèle.
