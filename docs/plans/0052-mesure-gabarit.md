# Plan 0052 — Mesurer les causes de sortie du gabarit

## Objectif

Compter les documents dont les constructions entrent dans le chemin `pipeline` élargi par 51.12 et expliquer chaque refus par un ensemble reproductible de causes.

## Périmètre

Dedans : mesure statique sur YAML local, tableaux anonymes et guide de restitution. Dehors : export, exécution, certification d'une cible, accès réseau et publication des résultats privés. La mesure de fréquence des trois mécanismes de rang reste celle de 0048.

## Références

Plan moteur 51 §2.2, §6, §10 (51.11 et précision du 21 décembre 2026 de 51.12), §13 et D4. Plan Atlas 0048, brief §3, ADR 0010, 0025 et 0074, modèle `nodes.py`, catalogue moteur `op_catalog.py`.

## Spécification

- Un seul fichier Python autonome, stdlib et PyYAML. Copier les noms et alias du catalogue au 21 décembre 2026. Signaler la disponibilité de SQLGlot. Une présence dans son parseur ne suffit pas à démontrer une traduction fermée.
- Reprendre le parcours, la résolution des variantes et l'unité de 0048. Mesurer les ancêtres de la sortie une fois, séparer les remplacements sans canonique, compter les nœuds détachés. Les champs descriptifs restent hors mesure.
- Compter une fois par document chaque cause et chaque combinaison exacte non vide. Liste v1 : nœud inconnu, expression hors catalogue, ordre lignes d'abord, fenêtre hors rang k, rang sans départage, jointure sans clés d'égalité, opérateur de filtre hors catalogue, plateforme différente, SQL libre. Les fonctions d'agrégation et les conditions de having sont contrôlées comme celles des autres nœuds.
- Les paires de clés et le contrôle de cardinalité sont représentables. Une référence versionnée à un KPI est une dépendance. Pour une expression dérivée, résoudre les noms de mesures en amont et appliquer la grammaire de 51.12 C. Reconnaître la ligne de rang par entité avec ordre et départage distincts, dans un dédoublonnage ou un ROW_NUMBER filtré à un entier positif.
- Une cible peut être fixée par `--target`. Sans cible imposée, une seule plateforme parmi les sources atteignables suffit. Une opération procédurale cachée derrière une source ne se voit pas. Le corpus de référence surreprésente fenêtres, rangs et CASE.
- Markdown par défaut, JSON facultatif, versions et compteurs dans les deux. Seul `--details` ajoute des chemins et leurs causes pour le diagnostic local.

## Critères d'acceptation

1. Chaque cause a un témoin synthétique et les quatre constructions de 51.12 ont chacune un cas admis.
2. Les variantes et les nœuds détachés respectent le dénominateur de 0048. Deux causes sur un document donnent une seule combinaison.
3. Les deux formats agrégés sont exempts de noms privés. L'exécution isolée fonctionne sans moteur, Atlas ni SQLGlot.
4. Le tableau de la démo est rejouable et le gate core passe.

## Tests

Tests unitaires sur graphes synthétiques et tests CLI dans un dossier temporaire. Rejouer la commande sur `examples/espace-nordis/`.

## Dépendances

0048 pour les conventions de mesure, 51.9 et 51.12 pour la définition du gabarit.

## Estimation

M. La difficulté porte sur la provenance des mesures et la distinction entre un rang produit et une ligne réellement sélectionnée.
