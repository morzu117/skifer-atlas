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

## Mise en œuvre

Le [guide de mesure locale](../guides/mesure-gabarit.md) décrit les deux formats et la restitution privée. La grammaire fermée fonctionne aussi sans SQLGlot. L'ordre Atlas `rows_first` et la graphie `row_first` du brief alimentent la même cause. Les résultats d'un KPI référencé servent à identifier ses mesures par produit et version. Le référent est compté comme un document indépendant.

La comparaison des constantes au catalogue du moteur à `d62e93c` retrouve 33 opérateurs de filtre, 21 opérations de colonne et 20 fonctions ou graphies d'agrégation, alias compris. La mesure conserve les restrictions Atlas sur `first`, `last` et l'arrondi dans un calcul.

### Espace de démonstration

Le sous-dossier `kpis/` donne à lui seul quatre documents lus et quatre dans le gabarit. Le tableau ci-dessous couvre aussi le concept et les trois variantes.

Commande depuis la racine : `core/.venv/bin/python scripts/mesure_gabarit.py examples/espace-nordis/`.

Version 1.0 · Vocabulaire 2026-12-21 (op_catalog d62e93c, causes v1) · SQLGlot présent

Cible : commune aux sources de chaque document

Lus 8 · Ignorés 5 · Illisibles 0

| Documents | Graphe résolu | Variante sans canonique |
|---|---:|---:|
| Dans le gabarit | 8 | 0 |
| Hors gabarit | 0 | 0 |
| Nœuds hors sortie | 0 | 0 |
| Nœud hors vocabulaire | 0 | 0 |
| Expression hors catalogue | 0 | 0 |
| Métrique lignes d’abord | 0 | 0 |
| Fenêtre hors rang k | 0 | 0 |
| Rang sans départage | 0 | 0 |
| Jointure sans clés d’égalité | 0 | 0 |
| Opérateur de filtre hors catalogue | 0 | 0 |
| Plateforme différente | 0 | 0 |
| SQL libre | 0 | 0 |
| Combinaisons observées | Aucune | Aucune |
