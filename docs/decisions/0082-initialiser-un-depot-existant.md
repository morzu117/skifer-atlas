# ADR 0082 — Initialiser un dépôt existant comme espace

Date : 2026-12-03 · Statut : **acceptée**

## Contexte

Un dépôt contenant déjà des fichiers ne peut pas être rattaché par la création d'un espace
neuf. Il doit pouvoir devenir un espace sans modifier son contenu existant.

## Décision

Une fonction commune produit et écrit `atlas.yaml` et `governance.yaml` pour la création
comme pour l'initialisation : les deux chemins donnent les mêmes fichiers et la même
identité de référent. L'écriture refuse la présence de l'un des fichiers, même invalide :
compléter un espace à moitié initialisé risquerait de lui attribuer une autre gouvernance.
Si la seconde écriture échoue, la première est retirée.

La commande `atlas init` ne lance aucune commande Git qui modifie le dépôt ou touche le réseau. Le propriétaire du dépôt contrôle
lui-même la validation et la publication des fichiers. Les fichiers restent à la racine,
conformément à sa décision et à la disposition que lit Atlas ; un espace dans un
sous-dossier n'est pas pris en charge.

## Conséquences

Le dépôt peut contenir d'autres fichiers sans qu'Atlas les modifie. Il faut ensuite valider
et pousser les deux fichiers avant de rejoindre l'espace par l'adresse du dépôt.
