# Plan 0042 — Un point d'accès « Groupe » pour toutes les entités

## Objectif
Dans un entrepôt unifié, déclarer une seule fois le point d'accès et s'y connecter une seule fois pour toutes les entités, au lieu d'un point par entité (`dbx-fr`, `dbx-de`… identiques).

## Contexte
Feature 4 de `docs/features-a-shaper.md`, étape 1. Le format le permet déjà : l'entité d'un point d'accès est facultative, et un point sans entité s'affiche « Groupe » sur l'écran Connexions. Mais la comparaison (`compare/service.py::choose`) ne retient que les points dont l'entité est celle de la déclinaison : un point « Groupe » n'est jamais choisi.

## Périmètre
**Dedans** :
- choix automatique d'un point « Groupe » à défaut d'un point propre à l'entité ;
- messages d'ambiguïté et d'absence ;
- aperçu du lancement, qui nomme le point retenu.

**Dehors** :
- le périmètre d'une entité (étape 2, avec le nom lisible : changement du format d'`atlas.yaml`) ;
- une liste explicite d'entités par point d'accès ;
- la modification d'un point d'accès existant depuis l'écran (question 3, en attente).

## Décisions (7 décembre 2026)
Lancé selon les recommandations des questions 1 et 2 de la feature 4, le propriétaire ayant demandé de poursuivre. Les questions 3 (modifier un point d'accès) et 4 (périmètre et nom lisible) restent ouvertes. Décision : ADR 0090.

## Spécification
- Pour une déclinaison de l'entité E sur la plateforme P, l'ordre de choix est le suivant :
  1. le point désigné dans la requête (`access_points`), comme aujourd'hui ;
  2. sinon, l'unique point de P dont l'entité est E ;
  3. sinon, l'unique point « Groupe » de P (sans entité).
- `ambiguous_access_point` à chaque niveau où plusieurs points conviennent. `no_access_point` sinon, avec un message qui dit qu'on peut déclarer un point pour l'entité ou un point « Groupe ».
- REST (`duckdb`) : même règle.
- Le panneau de lancement affiche, pour chaque déclinaison, le point retenu et, s'il est partagé, la mention « Groupe ».
- Le token reste rangé par point d'accès : une connexion au point « Groupe » sert toutes les entités.

## Critères d'acceptation
1. Avec seulement un point « Groupe » Databricks, comparer nordis-fr et nordis-de lance les deux déclinaisons sur ce point, avec une seule connexion.
2. Avec un point propre à nordis-fr et un point « Groupe », nordis-fr prend son point, nordis-de le point « Groupe ».
3. Deux points « Groupe » sur la même plateforme, sans point propre : `ambiguous_access_point`, qui les nomme.
4. Aucun point : `no_access_point`, avec un message qui cite les deux possibilités.

## Tests
- pytest : les quatre critères, avec et sans point désigné dans la requête, et pour REST.
- Vitest : la mention « Groupe » dans le panneau de lancement.
- Playwright (agent Claude distinct) : critères 1 et 2 par le vrai geste, avec le faux Databricks.

## Dépendances
0008, 0009, 0015 ; ADR 0012.

## Estimation
**S**.

## Mise en œuvre

- La préparation choisit le point désigné, puis le point propre à l’entité, puis le point Groupe de la plateforme ; les ambiguïtés et absences restent explicites. La même règle s’applique aux sources REST compilées en DuckDB.
- L’aperçu indique le point retenu et sa portée Groupe ; le panneau l’affiche pour chaque déclinaison. Le contrôle d’accès reste dédupliqué par point.
- Les tests couvrent les quatre critères, la désignation explicite, l’exécution sur les points retenus et l’affichage. La recette Playwright reste à la charge de l’agent distinct prévu au plan.
