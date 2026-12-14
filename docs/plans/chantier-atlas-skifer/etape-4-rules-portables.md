# Étape 4 — Des rules portables, calquées sur le YAML

| | |
|---|---|
| **Projets concernés** | Skifer. Atlas : rien |
| **Dépend de** | Plan 50 du moteur : le mode strict et `calc:`, présents sur sa branche |
| **Taille** | M pour l'étage YAML, L si l'étage Python s'avère nécessaire |
| **Statut** | Proposé le 8 décembre 2026, non shapé |
| **Origine** | Question du propriétaire du 8 décembre 2026. Plan rédigé par Claude, hors de l'idéation en binôme |
| **Contre-revue** | Codex (`gpt-6.2-astra`), 8 décembre 2026 : corrections intégrées |

## Objectif

Une rule de calcul tourne sur toutes les plateformes, comme le YAML. Aujourd'hui, une rule Python ne tourne que sur Spark.

## Le principe

Une rule devient portable quand elle **décrit** un calcul au lieu de l'**exécuter** sur un DataFrame Spark. C'est la recette du YAML : compilé une fois en SQL, rendu pour chaque cible, refusé là où le résultat n'est pas prouvé.

## Constats

- **Les rules Python sont liées à Spark.** L'ADR 0001 du moteur (décision 1) : hors Spark, Skifer n'exécute que du SQL compilé ; les rules Python « ne sont pas promises hors Spark ». Un type portable (`sql_projection`) est nommé puis reporté par les plans 46 et 49 (§13).
- **Le compilateur SQL refuse aujourd'hui tout pipeline qui a des rules.** `skifer: src/skifer/core/sql_compiler.py`, `_reject_uncompilable` : une liste `business_rules` non vide lève une erreur, quel que soit le contenu des rules.
- **Trois types de rules** (`skifer: docs/rules.md`) : `projection` rend un dictionnaire `{colonne: expression}` ; `aggregation` ; `transform` rend un DataFrame, c'est l'échappatoire.
- **Les rules réelles sont des calculs de colonnes.** Lu dans `~/Projects/demo_sts/rules` le 8 décembre 2026 (ce dépôt n'a pas été vu par Codex) : 14 rules, dont 11 déclarées `transform`. Elles n'emploient que huit fonctions : `col`, `when`, `lit`, `round`, `upper`, `datediff`, `current_date`, `concat_ws`. Celles de `order_rules.py` sont un `withColumn` chacune.
- **Le catalogue couvre une partie.** Sur la branche du plan 50, il a 21 entrées, dont `calc:` (arithmétique fermée) et `bool:`. Deux nuances : `expr:` en fait partie et le mode strict l'interdit ; `nvl:` et `coalesce:` sont deux noms de la même opération. Il manque l'écart entre deux dates, la date du jour et la concaténation.
- **`when:` ne teste que la colonne source.** Il accepte plusieurs branches, toutes évaluées sur la même colonne (`sql_compiler.py`). Une condition sur deux colonnes (« premium ET montant ≥ 200 ») ne s'écrit pas.
- **Le plan 50 ne migre pas les projets consommateurs** : c'est hors de son périmètre.

## Ce qu'il faut faire dans Skifer

### S4.1 — Mesurer avant de construire

Un script qui classe chaque rule enregistrée de `examples/` et de `demo_sts` : déjà exprimable dans le dialecte ; exprimable avec une opération manquante, laquelle ; a besoin de Spark, pourquoi. Aucun comportement ne change. Le résultat décide de la suite.

### S4.2 — Les opérations manquantes

Écart entre deux dates, concaténation, condition sur plusieurs colonnes, et ce que la mesure fera apparaître. Chacune suit le parcours imposé par l'ADR 0001 : catalogue, IR, compilateur SQL, backend Spark, JSON Schema, ligne dans la matrice des capacités, test de parité exécutée.

**La date du jour** demande une décision plutôt qu'un ajout : elle rend un calcul non reproductible. Recommandation : un paramètre de date d'exécution passé au pipeline, pas une fonction.

### S4.3 — Nommer et réutiliser une rule écrite en YAML

Une rule a un nom et se référence depuis `business_rules:`. Il faut la même chose pour un bloc de colonnes déclaratif, sans inventer de format : la grammaire reste celle de `add_columns`. Les `partials` existants ne conviennent pas tels quels, ce sont des sous-pipelines complets exposés sous un alias (`docs/core.md`). C'est la décision de conception de cette étape.

### S4.4 — Résoudre les rules YAML avant le refus du compilateur

Le compilateur doit résoudre les références à des rules YAML, et leur ordre d'application, **avant** son refus actuel. Une référence à une rule Python reste refusée tôt, avec son motif, avant toute lecture ; la façade prévue au plan 50 (50.8) annonce déjà ce refus avant l'import sur une liaison SQL.

### S4.5 — La preuve sur un projet réel

Réécrire en YAML les rules de `demo_sts` qui le permettent. Même résultat sur Spark et sur DuckDB. Ce point a pour préalable l'accès au dépôt `demo_sts` ; les autres non.

### S4.6 — Seulement si la mesure le justifie : la rule Python qui décrit

La fonction rend toujours un dictionnaire de colonnes, construit avec un petit vocabulaire fourni par Skifer et limité au catalogue, au lieu des `Column` de PySpark. Sur Spark, le moteur en fait des `Column` ; ailleurs, du SQL compilé. C'est un plan à part, à ouvrir si la mesure montre des rules qui ont réellement besoin de Python (boucles, fabriques).

## Ce qu'il faut faire dans Atlas

Rien. Cette étape n'est pas un préalable de l'étape 5 : un calcul d'Atlas qui a un équivalent dans le catalogue s'émet directement dans `add_columns`, sans rule nommée. Atlas profite surtout des opérations ajoutées en S4.2, qui élargissent ce qu'il peut traduire.

## Décisions à prendre

1. **Forme d'une rule nommée en YAML** (S4.3).
2. **Date du jour** : paramètre ou fonction (S4.2).
3. **Sort des rules `transform` existantes** : les laisser, ou demander leur migration quand un équivalent YAML existe. Recommandation : les laisser, et signaler l'équivalent au lint.

## Terminé quand

- La mesure est publiée et chiffre les trois classes.
- Un pipeline qui référence une rule YAML se compile en SQL ; le même, avec une rule Python, est refusé sur DuckDB avec son motif.
- Les rules de `demo_sts` exprimables en YAML le sont, avec le même résultat sur deux cibles.

## Dehors

- **Une bibliothèque de DataFrame universelle.** L'ADR 0001 l'interdit : le sens des opérations serait porté par un tiers.
- **Traduire les `Column` de PySpark en SQL.** Il faut une session Spark pour le faire.
- Les fenêtres, les jointures et les traitements en plusieurs passes : ils restent `transform`.

## Risques

- Croire qu'une rule est portable parce que les outils sont verts. Le verdict statique des rules (plan 50.4) juge le SQL d'auteur et la lisibilité du code ; la garde de dérive de la matrice compare des listes de clés. Aucun des deux ne prouve qu'une rule traduite donne le même résultat : le seul critère est la parité exécutée.
- Reconstruire peu à peu l'API de PySpark à l'étage Python. Le garde-fou est de le limiter au catalogue.
