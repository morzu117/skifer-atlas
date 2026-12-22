# Plan 0055 — Carte des KPI

Statut : proposé, à valider par le propriétaire avant tout développement.

## Objectif
Lire l'état d'un espace, comprendre un écart et relire une proposition sans passer d'écran en écran.

## Contexte
Décision : ADR 0101. Maquette cliquable : « Atlas, refonte de l'interface » (chiffres en partie fictifs). L'application est aujourd'hui répartie en cinq vues, plus la fiche et l'éditeur.

## Périmètre
**Dedans** : navigation, Catalogue, Comparaison, fiche, Propositions, place de Connexions et d'Administration.

**Dehors** :
- l'éditeur de graphe, sa soumission comprise ;
- le format YAML, la gouvernance, les règles de validation ;
- le contenu des formulaires de Connexions et d'Administration, seulement déplacés ;
- les comparaisons planifiées.

## Ce qui existe déjà côté serveur
- `GET /comparisons/matrix` : tous les KPI, leurs déclinaisons, le dernier résultat, le nœud divergent et `stale`.
- `GET /documents/{id}/canonical-diff` : l'écart de définition, pour le panneau.
- `GET /comparisons/{n}` : les cellules hors tolérance.
- `POST /comparisons/preview` et `POST /comparisons` : une comparaison par KPI. Des comparaisons différentes peuvent coexister (ADR 0042).

Les lots 1 à 4 ne demandent donc pas, à ce stade, de nouvelle route. À confirmer au début de chaque lot.

## Spécification

### Lot 1 — La carte et son panneau
- Grille : une ligne par KPI, une colonne par entité de l'espace. Case : part dans la tolérance, écart maximal, ton des seuils actuels (99 / 90).
- États d'une case : comparée, comparée sur une ancienne version (`stale`), jamais comparée, sans déclinaison (« suit le canonique »).
- Les concepts forment une liste sous la grille. Recherche (synonymes compris) et filtres Domaine, Propriétaire, Statut, Type conservés ; seul Domaine est visible d'emblée.
- Cliquer une case ouvre le panneau à droite : nœud divergent, avant / après, lignes hors tolérance, justification, alertes. Le nœud divergent reste annoncé comme une piste, pas une preuve.
- La case ouverte vit dans l'adresse ; les flèches parcourent la grille.
- Brouillons et « Nouveau concept ou KPI » restent sur cet écran.

### Lot 2 — Comparer depuis la carte
- « Comparer » dans le panneau et sur la fiche lance avec le premier scope déclaré et la tolérance du KPI. « Options » déplie les réglages actuels.
- « Tout comparer » enchaîne les KPI affichés, un à la fois, avec une progression et un arrêt. Un échec n'arrête pas la suite ; un bilan liste les échecs et les KPI ignorés faute de scope.
- Avant le départ, un seul récapitulatif : nombre de KPI, plateformes interrogées, connexions manquantes à établir, alertes. L'exécution consomme les ressources des plateformes : rien ne part sans ce geste.
- L'historique complet reste accessible depuis la carte.

### Lot 3 — La fiche en une page
- Dans l'ordre : définition et graphe, déclinaisons avec leur écart, ce qui a changé, ce qui en dépend, implémentations, scopes et comparaisons.
- Les deux dernières sections sont repliées. Le diff avec la version précédente s'ouvre sur la ligne de la version.
- La fiche d'une déclinaison montre directement son écart au canonique.

### Lot 4 — Relire à la suite
- « À relire » montre d'abord ce qui attend la personne. Approuver ou demander des changements affiche la suivante ; « Passer » la remet en fin de file.
- Le changement est résumé en avant / après ; le diff des graphes reste dessous.
- La fusion reste un geste distinct. La liste filtrable de toutes les propositions reste accessible.

### Lot 5 — Navigation
- Deux entrées, « Carte des KPI » et « À relire » ; « Connexions et réglages » en bas.
- Zone « À traiter » en tête de la carte : relectures, cases sous le seuil, connexions expirées. Absente si elle est vide.
- L'app rouvre le dernier espace utilisé ; le sélecteur garde l'accès à la liste des espaces.
- Recherche globale (⌘K, Ctrl K) : documents et actions. Dans l'éditeur, ses raccourcis priment.

## Critères d'acceptation
1. Depuis la carte, un clic sur Revenu net × nordis-de affiche le nœud n02, l'avant / après et la ligne de septembre 2026 hors tolérance.
2. Une case périmée ou jamais comparée ne peut pas être prise pour une case conforme, sans se fier à la couleur.
3. « Tout comparer » avec un KPI en échec termine les autres et nomme l'échec ; l'arrêt n'en lance plus aucun.
4. Toutes les informations des six onglets actuels sont dans la fiche.
5. Approuver une proposition affiche la suivante, et le décompte du dépôt correspond.
6. Les anciennes adresses (`catalogue`, `comparaison`, `?tab=`, `?diff=canonique`) mènent au bon endroit.
7. Aucune violation axe sérieuse ou critique ; tout se fait au clavier.

## Tests
- Vitest par écran ; Playwright pour les critères 1 à 7, scénarios S-0055-xx, avec WebKit pour la grille et le panneau.
- Coût à prévoir : 30 fichiers e2e citent l'adresse du Catalogue et 25 celle de la Comparaison. Les scénarios sont adaptés dans le lot qui change leur écran, sans perdre la règle vérifiée.

## Ordre
1, 2, 3, 4, 5. Les anciens écrans restent en place jusqu'à ce que leur remplaçant soit livré. Le lot 1 est utilisable seul et permet de juger la direction avant la suite.

## À trancher par le propriétaire
1. Au-delà de combien d'entités la grille doit-elle changer de forme ? Proposition : la première colonne reste fixe et la grille défile ; rien d'autre avant un cas réel.

## Dépendances
0011, 0012, 0014, 0015, 0016, 0017 ; ADR 0012, 0015, 0016, 0018, 0019, 0042.

## Estimation
Lot 1 : **M**. Lot 2 : **M**. Lots 3 et 4 : **S** à **M** chacun. Lot 5 : **S**.
