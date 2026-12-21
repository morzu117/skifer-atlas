# ADR 0100 — Résultat de comparaison au grain du pipeline

Date du 21 décembre 2026. Décision du plan 0054, en application de D7.

Le plan 0009 confronte un canonique rebranché à une déclinaison, sur une période et une granularité choisies. Le plan moteur 51.14 B confronte deux calculs de la même définition exportée, au grain fixé par le modèle livré. Réutiliser les colonnes « canonique » et « déclinaison » pour désigner des compilateurs rendrait ambiguës la matrice 10.5 et la convergence des KPI.

La commande et le POST de comparaison acceptent donc aussi un seul KPI, éventuellement sa déclinaison. Ce parcours construit son export strict à chaque demande. Il lie le SQL Atlas, la liste des métriques et le périmètre à la résolution de 0053 qui a produit le dossier. Il conserve toutes les cellules dans une table dédiée du schéma DuckDB des résultats. L’identifiant permet de relire la comparaison après un changement de logiciel. Les anciens résultats du plan 0009 continuent de décrire les deux définitions comparées.

Le dénominateur de l’écart en pourcentage est la valeur Atlas, selon la formule de l’ADR 0012. Les deux valeurs sont conservées même pour un écart inférieur à la tolérance. Les décimaux sont des chaînes JSON pour conserver leurs chiffres. Une clé présente d’un seul côté porte le nom du côté absent, y compris si la valeur présente est elle-même NULL. En mode Fabric, chaque cellule contient uniquement sa valeur Skifer. Ce mode ne produit aucun verdict de parité.

Le point distant fixe la cible et l’identité du lecteur. Un éventuel renouvellement du jeton reprend la séquence depuis les pré-contrôles. En recette locale, les sources gardent leur plateforme déclarée dans l’export et les deux SQL s’exécutent sur DuckDB. Les fixtures CSV sont chargées ensemble en mémoire. Une base DuckDB publiée, ouverte en lecture seule, peut fournir les relations des préparations et des KPI référencés.
