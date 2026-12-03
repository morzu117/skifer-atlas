# ADR 0084 — Concept sans graphe sans canevas

Date : 2026-12-03 · Statut : **acceptée**

## Contexte

À l'ouverture de « Date de référence », le canevas vide et sa palette masquent le fait que les propriétés du concept sont éditables dans le panneau latéral. Le propriétaire a constaté que cet écran donne l'impression que rien n'apparaît.

## Décision

Un concept sans nœud présente ses propriétés comme contenu principal, avec une explication et une action pour ajouter un graphe. Le graphe reste optionnel : l'ouverture du canevas ne crée aucun bloc vide. On peut revenir au formulaire avant de poser un nœud ; retirer le dernier nœud y ramène également, et l'annulation le rétablit.

Les concepts avec graphe, les KPI et les déclinaisons gardent le canevas. La validation, la soumission et l'édition YAML restent disponibles.

## Conséquences

Le contenu sémantique du concept est visible dès l'ouverture. La construction d'un graphe reste possible lorsque le concept en a besoin.
