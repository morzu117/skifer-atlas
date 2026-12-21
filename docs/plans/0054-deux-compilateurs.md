# Plan 0054 — Comparer les compilateurs au grain du KPI exporté

## Objectif

Chaque comparaison d’un KPI exporté en pipeline exécute le SQL du moteur sur le point du lecteur et rend les écarts avec le compilateur Atlas sur les cibles communes.

## Périmètre

La CLI et l’API comparent un KPI canonique ou une déclinaison résolue, au grain et sur le périmètre de son export strict. La comparaison canonique/déclinaison de 0009 porte sur deux graphes, parfois rebranchés et réagrégés à un autre grain. Ses requêtes et ses résultats gardent leur contrat. Le guide 10.5 prévoit une matrice par déclinaison et deux colonnes de valeurs métier. La comparaison des compilateurs est livrée en API et CLI.

## Références

Plan moteur 51 §4, D7, §10 51.14 B et §15 C1. Contrat de compile_export et protocole des pré-contrôles dans docs/integrations/atlas du moteur. Plans Atlas 0009, 0037, 0046 et 0053, ADR 0012 et 0099.

## Constat rejoué

Sur la branche avant 0054, trois tests de test_compare.py passent ensemble (sql_is_kept, fabric_cross_database et remote_runner_goes). Les runs enregistrés sont les SQL Atlas du canonique rebranché et de la déclinaison. Le runner distant transmet compiled.sql au connecteur, y compris sur Fabric. Aucun appel à compile_export sur ce parcours.

## Spécification

La requête identifie le KPI, son éventuelle déclinaison et le point d’accès. En local, DuckDB lit les fixtures du lecteur. Exporter avec construction pipeline obligatoire, puis appeler compile_export sur ce dossier pour le dialecte du lecteur. Les relations amont déclarées doivent être accessibles. Une erreur de validation, de capacité, d’accès ou d’exécution interrompt la comparaison.

Exécuter chaque join_check et exiger exactement un compte égal à zéro avant le kpi_sql. Une réponse tronquée est refusée à chaque étape. Sur Fabric, conserver les agrégats du moteur seul. Sur les cibles communes, exécuter le SQL Atlas du même graphe résolu, avec le même périmètre. Apparier par dimensions et mesure, indépendamment de l’ordre des lignes. Refuser les clés répétées et les schémas ambigus. Pour chaque écart donner la cellule, les valeurs nommées et la tolérance de 0009 (requête, KPI puis espace). Une cellule absente est hors tolérance. Ne promouvoir aucune valeur.

Le résultat local conserve la cible, le périmètre, la tolérance, les cellules et les versions skifer et sqlglot rendues par compile_export. À la relecture, une différence avec les versions installées marque le résultat « à relancer ». Le lecteur déclenche la nouvelle exécution avec ses droits.

## Critères d’acceptation

1. Sur DuckDB, les deux compilateurs donnent les mêmes cellules. Une mutation d’un seul SQL rend les deux valeurs de la cellule divergente.
2. Un doublon sur une clé contrôlée interrompt le calcul avant le KPI.
3. Sur le double Fabric de 0046, seul le SQL du moteur est exécuté. La recette réelle compare en lecture seule les mêmes fixtures inline à DuckDB.
4. Le résultat conserve les versions du compilateur et change d’état après simulation d’un changement de chacune des versions.

## Tests

Recette CLI et API, intégration DuckDB et connecteur Fabric simulé en CI. Sonde Fabric sous marqueur fabric hors CI, sautée en l’absence des trois variables de 0046. Gate Python du dépôt.

## Dépendances

0053, connecteurs Atlas et moteur épinglé avec le point 51.14 A.

## Estimation

M. Les principaux cas limites sont les mesures dérivées, les clés de cellule et le respect du périmètre entre les deux exécutions.

## Mise en œuvre

Le parcours d’un seul KPI passe par les points d’entrée de comparaison existants. La commande affiche les cellules et les versions. Le format JSON expose les mêmes champs que l’API. Un écart hors tolérance donne le code 2, un refus le code 1, une exécution réussie le code 0.

```sh
atlas compare nordis revenu-net --point dbx-fr
atlas compare nordis revenu-net --variant nordis-de --point dbx-de --schema finance
atlas compare ./espace revenu-net --duckdb-data ./fixtures --db ./atlas.duckdb --format json
atlas compare ./espace revenu-net --duckdb ./publication.duckdb --db ./atlas.duckdb
atlas compare nordis revenu-net --result IDENTIFIANT
```

Le POST sur `/api/workspaces/{ws}/comparisons` accepte par exemple `{"kpi_id":"revenu-net","point":"dbx-fr"}` et rend le résultat enregistré (201). Sans point, le serveur utilise les données de `ATLAS_COMPARE_DATA` si elles sont configurées. Le GET sur `/api/workspaces/{ws}/comparisons/compilers/{identifiant}` recalcule `needs_rerun` pour les deux versions installées. L’appel avec `variants` conserve le job 202 de 0009. L’[ADR 0100](../decisions/0100-comparaison-du-kpi-exporte.md) décrit le grain, le stockage et la lecture des valeurs. Le guide 10.5 couvre la comparaison entre définitions. Les surfaces livrées pour les compilateurs sont l’API et la CLI.

En CI, le KPI Revenu net de Nordis et les fixtures de compilation donnent 100 en octobre pour FR, 100 et 190 en novembre pour DE et FR, 180 en décembre et 50 en janvier pour DE. La mutation ajoute 10 au seul résultat Skifer. Le doublon de date arrête le parcours après la première requête. Le faux DB-API Fabric reçoit le pré-contrôle puis le KPI du moteur. Le faux serveur HTTP Databricks reçoit aussi le SQL Atlas, via l’accès OAuth du lecteur. Les tests simulent séparément un changement de version de Skifer et de SQLGlot.

La sonde Fabric utilise le même Revenu net et les mêmes lignes sur les deux moteurs. Après chargement des trois variables de 0046 dans son environnement, le propriétaire peut la lancer depuis la racine Atlas.

```sh
cd core && uv run pytest -q -p no:cacheprovider -m fabric tests/test_fabric_real.py::test_pipeline_revenu_net_moteur
```

### Écart observé sur Taux de service

Sur trois livraisons illustratives en janvier 2026 (deux FR, une ZZ), les deux SQL donnent FR = 1 ligne à temps sur 2 et un taux de 0,5. Pour ZZ, absent des entités déclarées, Atlas renvoie les deux comptages à 1 et le taux à 1. Le moteur ne rend aucune cellule ZZ. Dans le compilateur Atlas gelé, la restriction `entity_values` est appliquée lorsque l’agrégat est la sortie du graphe. Ce KPI se termine par un `metric_op`. La recette conserve les trois cellules ZZ avec leur valeur Atlas, `missing: skifer` et `within_tolerance: false`.
