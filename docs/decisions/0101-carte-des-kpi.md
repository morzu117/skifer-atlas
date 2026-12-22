# ADR 0101 — La carte des KPI remplace le Catalogue et la synthèse de Comparaison

Date du 22 décembre 2026. Direction choisie par le propriétaire. Plan 0055.

## Contexte

Le propriétaire trouve l'interface par moments trop « clicodrome », éditeur de graphe excepté. Chaque écran demande peu de clics, mais un même sujet est réparti : l'écart d'une entité se lit dans la Comparaison, sa cause dans la fiche de la déclinaison, sa justification dans un onglet de la fiche du KPI. Comprendre un écart demande 4 clics depuis l'accueil par la Comparaison, 5 par le Catalogue.

## Décision

- L'écran d'entrée d'un espace est une grille KPI × entité. Elle réunit la liste du Catalogue et la matrice de la Comparaison.
- Une case s'explique sur place, dans un panneau : écart, nœud divergent, valeurs avant et après, justification.
- La fiche d'un document est une seule page, sans onglets.
- La navigation se réduit à « Carte des KPI » et « À relire ». Connexions et Administration passent dans les réglages.
- L'éditeur de graphe ne change pas.

Deux autres directions ont été écartées : garder les cinq écrans en retirant des clics (l'information reste éclatée), et ouvrir sur une file de travail (moins adaptée à l'exploration). La carte reprend de cette dernière une zone « À traiter ».

## Conséquences

- Le brief décrit encore les écrans 10.1, 10.2, 10.5, 10.6 et 10.7 : cet ADR prévaut sur leur disposition, pas sur leurs règles. Le guide de style est mis à jour lot par lot.
- Les adresses actuelles restent valables et mènent à l'écran qui les remplace.
- Le principe « rien ne se cache » demeure : bypass, surcharge hors points déclarés et variante from scratch restent signalés dans la case, le panneau et la fiche.
