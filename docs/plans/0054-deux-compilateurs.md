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
