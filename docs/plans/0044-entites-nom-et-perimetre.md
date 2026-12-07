# Plan 0044 — Entités : nom lisible et périmètre

## Objectif
Donner à une entité un nom lisible et un périmètre (les lignes qui lui appartiennent dans un entrepôt unifié), appliqué automatiquement à ses comparaisons.

## Contexte
Feature 4, étape 2, et le nom lisible de la feature 2 (`docs/features-a-shaper.md`). Ils viennent après les plans 0041 (ajout d'une entité), 0042 (point « Groupe ») et 0043 (modifier un point d'accès). Décision : ADR 0092.

## Périmètre
**Dedans** :
- la forme objet des entrées de `entities` et sa lecture normalisée ;
- le périmètre d'entité appliqué en comparaison ;
- le nom et le périmètre saisis dans l'Administration ;
- le nom affiché dans les écrans ;
- la maquette et le style guide.

**Dehors** : renommer l'identifiant d'une entité ; retirer une entité ; un périmètre propre à une plateforme ou à un point d'accès.

## Décisions du propriétaire (7 décembre 2026)
Question 4 de la feature 4 : pas d'avis. C'est la recommandation qui est retenue, à savoir le nom et le périmètre ensemble, en un seul changement de format.

## Découpage
Un point = une PR, fusionnée sur une CI verte avant d'ouvrir la suivante.

| Point | Objet |
|---|---|
| 1 | Format, lecture normalisée, périmètre en comparaison, saisie dans l'Administration |
| 2 | Nom lisible affiché dans tous les écrans |

## Spécification

### Point 1
- **Modèle** (`repo/layout.py`, `WorkspaceMeta`) : `entities` accepte des chaînes et des objets `{id, label?, perimeter?}`, avec `extra="forbid"`. On refuse un `id` dupliqué ou invalide et un `perimeter` mal formé (grammaire `ConditionText`), avec `invalid_workspace` et un message qui nomme l'entrée. Les consommateurs actuels qui attendent la liste des identifiants la reçoivent sans changement, par une propriété `entity_ids` ou équivalent. Le registre local (`workspaces.yaml`) garde la liste des identifiants et les noms.
- **Écriture** : l'ajout (plan 0041) et la modification d'une entité écrivent la forme objet seulement si un nom ou un périmètre est présent. Ils conservent le reste du fichier à l'octet près, dans les cas couverts par le plan 0041.
- **Comparaison** (`compare/orchestrate.py`, `compile/scope.py`) : pour chaque déclinaison, le scope effectif est celui du scope choisi, avec le périmètre de l'entité ajouté en ET. Il s'applique au canonique rebranché comme à la déclinaison.
  - Une erreur de périmètre nomme l'entité : « Périmètre de l'entité nordis-de : … ».
  - L'aperçu du lancement montre, pour chaque déclinaison, le périmètre de son entité.
  - Le résultat enregistré garde le périmètre appliqué.
  - REST : même règle que le périmètre d'un scope, y compris `rest_perimeter_conflict`.
- **Administration**, section « Entités » :
  - chaque entité a « Modifier », qui ouvre deux champs, « Nom lisible » et « Périmètre » (une condition par ligne), avec la grammaire en aide, par exemple `entite:equals:DE` ;
  - « + Entité » propose aussi ces deux champs ;
  - validation à la saisie et côté serveur ;
  - envoi avec l'enregistrement existant (proposition de gouvernance), sous la forme `entities_changed: [{id, label?, perimeter?}]` à côté d'`entities_added` ;
  - justification rédigée : « Entité « nordis-de » : nom « Nordis Allemagne », périmètre entite:equals:DE. ».

### Point 2
- L'API expose le nom des entités avec l'espace (`entities` normalisées : `[{id, label}]`). L'app utilise un helper unique `entityLabel(ws, id)`.
- Le nom remplace l'identifiant dans :
  - les listes et les filtres (catalogue, propositions, comparaison, connexions, administration) ;
  - les titres de déclinaisons, « Revenu net · Nordis Allemagne ».
- L'identifiant reste en mono là où il est une clé (YAML, identifiants de documents, chemins).
- Sans nom, on affiche l'identifiant, comme aujourd'hui.

## Critères d'acceptation
1. Un `atlas.yaml` avec des identifiants seuls se lit et s'écrit comme avant, à l'octet près.
2. Depuis l'Administration, donner à `nordis-de` le nom « Nordis Allemagne » et le périmètre `entite:equals:DE`, puis enregistrer : une fois la proposition fusionnée, `atlas.yaml` contient la forme objet pour `nordis-de` seulement.
3. Comparer nordis-fr et nordis-de sur une table partagée, avec le périmètre `entite:equals:DE` sur nordis-de : la comparaison nordis-de ne lit que les lignes `entite = DE`, des deux côtés. L'aperçu affiche ce périmètre.
4. Un périmètre sur un attribut introuvable donne une erreur qui nomme l'entité, avant toute exécution.
5. Un périmètre mal formé est refusé à la saisie, et en 422 par l'API, sans écrire.
6. (Point 2) Le nom « Nordis Allemagne » s'affiche dans les écrans listés ; sans nom, c'est l'identifiant.

## Tests
- pytest : modèle (deux formes, refus) ; écriture (identifiants seuls inchangés, forme objet) ; périmètre en comparaison (deux côtés, ET avec le scope, erreur nommée, REST) ; Administration (validation, justification).
- Vitest : section Entités (Modifier, champs, validation) ; affichage du nom (point 2).
- Playwright (agent Claude distinct) : critères 2 à 6 par le vrai geste, scénarios S-0044-xx. Le critère 3 se vérifie avec le serveur de comparaison locale DuckDB (8799, `ATLAS_COMPARE_DATA`), dont les données de nordis-de mêlent des lignes DE et AT ; le cas FR et DE est couvert par pytest.

## Dépendances
0009, 0012 (scope et comparaison), 0041, 0042 ; ADR 0012, 0089, 0090, 0092.

## Estimation
**M** (point 1) et **S** (point 2).

## Mise en œuvre

7 décembre 2026 — point 1. `WorkspaceMeta` lit les deux formes et fournit les identifiants aux consommateurs existants ; le registre conserve aussi les noms. L'Administration envoie les ajouts et modifications dans la proposition de gouvernance. L'écriture remplace uniquement les entrées concernées d'`atlas.yaml`, sans réécrire le reste.

La comparaison ajoute le périmètre de l'entité au scope de chaque déclinaison, avant compilation des deux côtés. L'aperçu le présente et la synthèse enregistrée conserve le périmètre effectif, avec une migration additive de `results.summaries`. Les tests ciblés couvrent notamment les lignes FR et DE en DuckDB, le conflit REST et la validation de l'Administration. L'affichage du nom dans les autres écrans reste au point 2.

7 décembre 2026 — point 2. Les réponses des espaces conservent `entities` et exposent le dictionnaire `entity_labels` déjà présent dans le registre. Un helper commun choisit le nom lisible, ou l’identifiant en son absence, dans les écrans ; les identifiants de documents et les valeurs de dimensions restent inchangés. Le choix d’une nouvelle déclinaison présente à la fois le nom et sa clé.
