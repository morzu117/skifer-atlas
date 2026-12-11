# ADR 0097 — Relocalisation d'une source

Date : 2026-12-11 · Statut : **acceptée**

## Contexte

La recette du 10 décembre et l'issue #283 montrent qu'une entité peut utiliser la même logique sur une autre plateforme. Le remplacement de sa source est actuellement signalé hors points déclarés et exige une validation canonique, ce qui masque les véritables divergences.

## Options

1. Déclarer chaque source comme point de variation dans le canonique.
2. Reconnaître une relocalisation de source comme un troisième classement dérivé.
3. Conserver le classement hors points et la validation canonique pour tout remplacement de source non déclaré.

## Décision

L'option 2 est retenue. Un remplacement de source par une source de même identifiant est une relocalisation si, après normalisation des modèles Pydantic, seuls la plateforme, la table et le propriétaire peuvent différer ; le libellé est indifférent. Les colonnes, leurs types, fuseaux et formats, le concept, le binding et tous les autres champs restent identiques. Un point de variation déclaré reste prioritaire ; tout autre changement est hors points déclarés.

## Conséquences

La relocalisation suit la validation légère des déclinaisons et se traite en comparaison comme un point déclaré. Elle reste visible dans les listes de surcharges et les diffs, sans avertissement hors points. Le classement est calculé, sans ajout au YAML ; l'index reconstruit conserve un compteur de relocalisations. La nature de proposition `declared_point` est réutilisée car elle porte déjà la règle de gouvernance des déclinaisons.
