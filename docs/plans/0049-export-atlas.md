# Plan 0049 — `atlas export` : un KPI exporté au contrat `atlas-export/v1`, recalculé par Skifer

> **Décisions E1 – E7 retenues par le propriétaire le 16 décembre 2026** (recommandations).
> Découpage : P1 modèle (blocs `metrics:` et `completeness:`, migration de la clé de calendrier),
> P2 commande `atlas export`, P3 espace de test miroir de la fixture du moteur ; une branche, une PR.
> E6 : en attendant une version publiée du moteur, la branche épingle le commit `f6afd88` de
> `skifer` (branche `feat/plan51-51.6`, 51.6 A : `skifer atlas check-export`).

## Objectif
`atlas export` écrit, pour un KPI, la vue nommée, le modèle sémantique, le pont, le calendrier et
le manifeste `atlas-export/v1`, de façon déterministe (même définition et même exporteur → mêmes
octets). Un projet Skifer vide lit ces fichiers, crée la vue et retrouve les valeurs attendues.

## Contexte
Point 51.6 du Plan 51 du moteur (`skifer/docs/roadmap/51_atlas_liaison_plan.md`, §8 et jalon A1).
Côté moteur, le contrat est livré et élargi (51.3, 51.4, 51.5, 51.7, 51.8, 51.9) ; le vérificateur
des règles R1–R15 devient une commande du moteur, `skifer atlas check-export` (51.6 partie A, côté
`skifer`). Côté Atlas : moteur `v4.2.0`, calendrier fiscal à grains déclarés (plan 0047, ADR 0098),
script de mesure 51.11 (plan 0048).

## Constat : ce que le manifeste exige et qu'Atlas ne porte pas
| Exigence du manifeste | Dans Atlas aujourd'hui |
|---|---|
| Par métrique : `unit`, `additivity` (D2 : obligatoire pour un modèle livré par Atlas), `non_additive_dimensions`, `multi_entity` (D5 : déclaré par métrique dans Atlas), conversion de devise, `last_value` (D4) | Rien : une mesure est `[source, cible, fonction]`. |
| Périmètre : dimension entité, entités attendues avec devise et calendrier | Entités déclarées par l'espace (`atlas.yaml`), devise et calendrier par `semantics` du KPI et surcharge de déclinaison. |
| Complétude : lignes attendues par entité et période, seuil, délai (51.9) | Rien. |
| Clé de calendrier identifiant SQL (D1, R3) | `fiscal-nordis` (tiret). |
| Dimension de temps, dimension entité dans la sortie (R6) | Sortie du KPI groupée par la période ; l'entité est implicite (une déclinaison par entité). |

## Décisions (à valider — recommandation en gras)
| # | Question | Recommandation | Alternative |
|---|---|---|---|
| E1 | Où déclarer le sens de chaque métrique ? | **Un bloc `metrics:` facultatif du KPI, indexé par les mesures de la sortie : `unit`, `additivity`, `non_additive_dimensions`, `multi_entity`, `currency_conversion`. Facultatif à `check` (une info), obligatoire à `export` (refus nommant la métrique).** | Le rendre obligatoire à `check` : tous les KPI existants deviendraient invalides. |
| E2 | Que couvre un export ? | **Un KPI × les entités de l'espace qui ont une déclinaison (ou le canonique) sur la plateforme cible ; la vue est l'union des SQL résolus par entité, chacun avec une colonne entité constante.** Une entité dont la source est sur une autre plateforme est refusée en la nommant (montage `single_provider`, D5). | Un export par entité : le moteur ne verrait jamais le périmètre Groupe. |
| E2 révisée (16 décembre, retenue) | Constat : le KPI canonique de la démo groupe déjà sa sortie par une colonne entité venue de la source (`group_by: [mois_fiscal, entite]`), et une déclinaison groupe par sa propre colonne (`sociedad`) sur une autre plateforme. Une union par entité avec une colonne constante doublerait la colonne entité et rendrait toutes les entités par branche. | **Le KPI canonique seul, compilé une fois pour la cible. Le KPI déclare `entity_column` ; chaque entité attendue est identifiée par la valeur de son périmètre `<entity_column>:equals:<valeur>` dans `atlas.yaml` ; une entité sans ce périmètre est refusée en la nommant. Les déclinaisons par entité sont hors v1 (51.10, montage `consolidation_copy`).** | L'union par entité de E2 initiale. |
| E3 | Quel chemin de construction ? | **`view` en v1** (SQL compilé par Atlas pour la cible), comme prévu ; le chemin `pipeline` arrive avec le mode construction (51.13). Un KPI qui dépend d'une ligne de rang k (dédoublonnage, rang fenêtré) est **refusé** à l'export : R14 l'exige en `pipeline` (D4). | Exporter quand même en `view` : contredit D4. |
| E4 | Clé de calendrier (D1) | **Migration unique des clés de la démo en identifiants SQL (`fiscal-nordis` → `fiscal_nordis`), et `check` avertit sur une clé non conforme ; l'export la refuse.** | Traduction automatique à l'export : la définition exportée ne nommerait plus le calendrier qu'elle cite (R3). |
| E5 | Complétude | **Un bloc `completeness:` facultatif du KPI (lignes attendues par entité et période, seuil, délai), obligatoire à l'export.** | Une valeur par défaut : un seuil inventé certifierait des périodes à tort. |
| E6 | Version du moteur pour la CI d'Atlas | **Une version publiée du moteur qui porte 51.3 – 51.9 et `check-export` (décision de version de Julien) ; d'ici là, la branche épingle le commit de `main`.** | Épingler un commit de façon durable : écart à l'ADR 0003. |
| E7 | Forme de la commande | **`atlas export <kpi> --target <dialecte> --out <dossier>` en CLI seulement en v1 ; refus d'un arbre Git non propre (la provenance cite le commit).** | Un écran d'export dès la v1. |

## Spécification (sous réserve des décisions)
- Déterminisme : YAML trié et formaté de façon stable, fins de ligne `\n`, hashes SHA-256 de chaque
  artefact, provenance (commit de l'espace, chemin et hash de la définition, exporteur, versions du
  moteur SQL et du parseur SQL).
- Le manifeste porte les cibles avec le verdict de la matrice de capacités du moteur (R12), le
  calendrier au format du moteur, le périmètre, les modèles et leurs métriques.
- `skifer atlas check-export` et `skifer semantic validate --schema` passent sur chaque export, en CI.

### Précisions de mise en œuvre (16 décembre 2026)
- La démo garde ses sources `platform: databricks` ; la CI l'exporte avec `--target databricks`
  (vérification par le moteur sans exécution). Le recalcul sur DuckDB se fait sur un espace de
  test synthétique en `platform: duckdb`.
- `provenance.components.sql_engine` : le moteur d'exécution de la plateforme n'est pas connu à
  un export hors connexion. L'export écrit `{name: <cible>, version: unpinned}` — une absence
  dite, jamais une version inventée ; `sql_parser` porte la version de SQLGlot réellement
  utilisée par Atlas. La version effective du moteur est relevée à la certification (51.15).
- Périmètre multi-valeurs (constat de l'agent de dev : `nordis-de` couvre `DE` et `AT`, et la
  comparaison Atlas l'applique déjà). Le périmètre d'une entité de l'espace est
  `<entity_column>:equals:<V>` ou `<entity_column>:in:<V1>,<V2>` ; **chaque valeur devient une
  entité attendue du manifeste**. Le grain reste une ligne par (période, valeur d'entité), comme
  dans la comparaison ; aucun chiffre ne change. Toute autre forme de périmètre est refusée en
  nommant l'entité.

## Critères d'acceptation
1. Deux exports successifs d'une même définition sont identiques à l'octet.
2. L'export de la démo (Revenu net, après E1, E4 et E5) passe `skifer atlas check-export`.
3. Un projet Skifer vide crée la vue sur DuckDB et retrouve les chiffres de la comparaison Atlas.
4. Côté moteur, la fixture reconstruite de 46.5 est remplacée par une sortie réelle de l'exporteur,
   sans changer ses assertions de valeurs (point 51.6 partie B, dépôt `skifer`).
5. Chaque refus (métrique sans sens déclaré, entité sur une autre plateforme, ligne de rang k,
   clé de calendrier, complétude absente, arbre non propre) a son test.

## Dépendances
Plans 0007, 0044, 0047 ; moteur : 51.3 – 51.9 et 51.6 A.

## Estimation
L. Incertitudes : l'union par entité de SQL compilés séparément (colonnes alignées), la
correspondance entre les fixtures du moteur et un espace Atlas réel.

## Mise en œuvre — P1

Le KPI canonique porte les blocs facultatifs `metrics` et `completeness`. Le modèle
et le schéma publié par `atlas schema` décrivent le vocabulaire du contrat v1.
`atlas check` valide les noms de mesures et de colonnes contre la sortie. Une mesure
sans déclaration donne une info. Les deux modes de déclinaison héritent des blocs.
Le diff de versions classe leur ajout, leur retrait et leur modification comme critiques.

Dans Revenu net, n05 groupe la somme par mois fiscal et entité. Les scopes gardent
ces deux dimensions, ce qui donne `union_rows` et une ligne attendue par couple.
Le seuil de 1 et le délai de trois jours illustrent la complétude. L’espace et son
historique utilisent la clé `fiscal_nordis`. L’ancienne clé reste lisible et donne
l’avertissement `calendar_key_not_sql_identifier`.

### Vérification DuckDB

Les sept commandes `atlas run` du plan 0047 ont été rejouées sur la base
`c42d764` et après P1 avec les mêmes CSV, y compris les trois tables complémentaires
du point 2 de ce plan. Chaque exécution reçoit `--with kpis/revenu-net.yaml`.
Toutes les colonnes et toutes les lignes du CSV ont été comparées après tri,
sans arrondi.

| Document | Lignes identiques |
|---|---:|
| Revenu net | 5 |
| Marge brute | 5 |
| Panier moyen | 3 |
| Taux de service | 2 |
| Revenu net FR / ES / DE | 8 / 8 / 16 |

La commande suivante, depuis `core/`, reproduit la comparaison par entité.

```sh
uv run atlas compare ../examples/espace-nordis revenu-net --variants nordis-de,nordis-fr,nordis-es \
  --scope fy2026-mois-entite --duckdb-data tests/fixtures/compare/revenu-net --format json
```

Les 32 cellules coïncident, dimensions, valeurs, écarts et respect de la tolérance
compris. FR a 8 cellules sur 8 dans la tolérance, ES 6 sur 8 et DE 15 sur 16.
L’empreinte SHA-256 du relevé JSON des sept CSV et des cellules triées par entité,
mois et dimension `entite` vaut avant et après
`dce63b6216577eb810fecf851bb64ed09b499f16483e8dba2a1e542a2d512e43`.
Les cinq SQL de référence régénérés changent uniquement le nom du calendrier dans
le message du contrôle de couverture des dates.

## Mise en œuvre — P2

Depuis un espace Git propre, `atlas export` compile une fois le canonique pour la cible
et filtre sa colonne d’entité avant l’agrégation de sortie. Le compilateur fournit le nom
de la CTE de calendrier et la colonne datée qu’elle joint. Le modèle expose les dimensions
dans l’ordre du `group_by`. Une déclinaison `from_scratch` conserve sa propre colonne
physique, comme `sociedad` pour l’Espagne.

Le pont projette les colonnes de la vue par `op:col` et déclare la complétude au grain
entité et période. Le manifeste reprend le verdict de la matrice pour cette projection.
Pour la publication certifiée, le pont reprend l’identifiant, le propriétaire et la description éventuelle du KPI dans `data_product`, avec la version entière du KPI au format `X.0.0`.
L’unique champ de provenance marqué `unpinned` est `provenance.components.sql_engine.version`.
La certification 51.15 relèvera sa valeur. L’exporteur et SQLGlot donnent leur version
au moment de la compilation.

La provenance cite chaque KPI référencé, même transitivement, avec le SHA-256 des octets copiés depuis le fichier courant ou le tag demandé sous `kpi/<id>/v<version>.yaml`.
Si le graphe utilise deux versions du même KPI, l’export nomme le KPI et les deux versions et s’arrête avant toute écriture.

La CI Ubuntu produit les six fichiers pour Revenu net en Databricks et les vérifie
avec Skifer à `f6afd88`. Les entités attendues sont `FR`, `DE` et `AT`. La comparaison
sur les CSV de la démo, avant et après P2, donne les mêmes dimensions, valeurs, écarts
et verdicts pour les 32 cellules. FR compte 8/8 cellules dans la tolérance, DE 15/16 et
ES 6/8. L’empreinte SHA-256 des cellules JSON triées par entité puis par contenu vaut
`3fa1297cd2169541fccd8878744a452aad8019a5a101d31c49f49242f82706c9` dans les deux cas.

L’espace synthétique `core/tests/fixtures/export/` fournit une table DuckDB de trois
ventes. Le test crée la vue en mémoire, compile la projection avec Skifer et retrouve
les deux lignes de `atlas run`, 5 pour A et 7 pour B. Une vente ajoutée pour une
entité hors périmètre est exclue. Les deux exports successifs sont comparés fichier
par fichier, octet par octet.

## Mise en œuvre — P3

L’espace `core/tests/fixtures/export/contrat-moteur/` reprend les cinq nœuds de
Revenu net et le calendrier `fiscal_nordis` de la fixture du moteur. Il lit les
factures de `main.fact_facturation` sur DuckDB. Les entités A et B ont le même
calendrier. Le mois de janvier commence le 26 décembre, celui de février le
26 janvier. La colonne `mois_fiscal` porte leur `value` selon D1.

`core/tests/fixtures/export/contrat-moteur.expected/` est la sortie de
`atlas export revenu-net --target duckdb --schema main` que le moteur reprendra
en 51.6 B (critère 4). Le test réexporte depuis un dépôt Git temporaire et compare
les six fichiers à l’octet. Seule la valeur de `provenance.atlas_commit` dans
`export.yaml` est normalisée. Les cinq empreintes d’artefacts sont indépendantes
de ce champ. La référence passe `skifer atlas check-export` et la validation du
modèle sémantique. Sur les données synthétiques de `atlas_runtime`, la vue rend
exactement les trois lignes du test moteur.

| mois_fiscal | entite | revenu_net |
|---|---|---:|
| 2026-01-01 | A | 140.00 |
| 2026-01-01 | B | 180.00 |
| 2026-02-01 | A | 75.00 |

Sur la démo Nordis, la comparaison décrite en P1 donne 32 cellules identiques
avant et après P3, avec la même empreinte qu’en P2
(`3fa1297cd2169541fccd8878744a452aad8019a5a101d31c49f49242f82706c9`).
Les cinq SQL de référence de Revenu net ont été régénérés avec `ATLAS_UPDATE_GOLDEN=1`.
