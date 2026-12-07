# ADR 0090 — Un point d'accès « Groupe » sert toutes les entités

Date : 2026-12-07 · Statut : **acceptée** (plan 0042)

## Contexte

Dans un entrepôt unifié, toutes les entités lisent les mêmes tables. Pendant la recette réelle du 4 décembre 2026, comparer `nordis-de` a demandé de redéclarer `dbx-fr` à l'identique sous le nom `dbx-de`, puis de s'y reconnecter. Le format admet déjà un point sans entité, affiché « Groupe », mais la comparaison ne choisissait que les points de l'entité de la déclinaison (ADR 0012).

## Décision

- Un point d'accès sans `entity` est un **point « Groupe »** : il sert toutes les entités de l'espace.
- Choix du point pour une déclinaison de l'entité E, sur la plateforme P :
  1. le point désigné dans la requête ;
  2. sinon, l'unique point de P dont l'entité est E ;
  3. sinon, l'unique point « Groupe » de P.
- Plusieurs candidats au même niveau : `ambiguous_access_point`. Aucun : `no_access_point`.
- Le token reste rangé par point d'accès (ADR 0008) : une connexion au point « Groupe » sert toutes les entités qui l'utilisent, avec les droits de la personne qui lance la comparaison.
- Aucun changement de format.

## Conséquences

- Un point propre à une entité reste prioritaire : les espaces actuels ne changent pas de comportement.
- Le périmètre d'une entité (les lignes qui lui appartiennent dans la table partagée) n'est pas traité ici. La comparaison mesure l'écart de logique sur les mêmes lignes des deux côtés ; le périmètre viendra avec le changement de format d'`atlas.yaml` (feature 4, étape 2).
