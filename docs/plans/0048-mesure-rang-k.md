# Plan 0048 — Mesurer la dépendance des KPI à une ligne de rang k par entité

## Objectif
Un script autonome compte, sur un ensemble de pages Atlas qu'on ne voit pas, combien de KPI
dépendent d'un dédoublonnage ou d'une ligne de rang k par entité, et rend un tableau des causes
agrégé, sans nom de page.

## Contexte
Point 51.11 du Plan 51 du moteur (`skifer/docs/roadmap/51_atlas_liaison_plan.md`, §10, D4),
corrigé le 14 décembre 2026 après relecture externe : la mesure compte **trois** mécanismes, et
le besoin est « la ligne de rang k par entité dans un ordre déclaré » (première, dernière,
avant-dernière…), pas seulement la dernière valeur. Le script vit dans `skifer-atlas`, qui lit
nativement les pages ; le plan du moteur y renvoie. Un tiers le lancera sur ses pages privées,
avec un skifer-atlas épinglé sur un commit plus ancien (`0308644`, 26 novembre 2026), et ne
renverra que le tableau.

## Périmètre
**Dedans** : un script Python autonome, ses tests sur des pages synthétiques, sa documentation.
**Dehors** : toute décision sur D4 (le chiffre mesuré sert à rouvrir D4, il n'entre pas dans le
dépôt) ; toute modification du modèle des nœuds ; tout envoi réseau.

## Références
Plan 51 du moteur : D4, 51.9, 51.11. Issue #270 (graphe « dernier score par ticker »). ADR 0074
(expressions SQL). `core/src/skifer_atlas/model/nodes.py` (vocabulaire des dix nœuds).

## Spécification
- **Emplacement et dépendances.** `scripts/mesure_rang_k.py`, un seul fichier, exécutable par
  `python scripts/mesure_rang_k.py <dossier> [<dossier> …]`. Python ≥ 3.11, bibliothèque standard
  et PyYAML seulement ; **aucun import de `skifer_atlas` ni de `skifer`**, pour tourner avec
  n'importe quel checkout d'Atlas depuis `0308644`. SQLGlot facultatif : s'il est importable, il
  sert à lire les expressions ; sinon une lecture lexicale prudente, et la sortie le dit.
- **Entrée.** Les fichiers `*.yaml` / `*.yml` sous les dossiers donnés (récursif, liens
  symboliques non suivis). Un fichier qui n'est pas une page Atlas à graphe (`kind` absent, pas de
  `graph`) est compté comme ignoré, jamais une erreur fatale. Un YAML illisible est compté comme
  illisible. Aucun chemin codé en dur, aucun accès réseau.
- **Unité de compte.** Un document à graphe (`kpi`, `concept`, variante `from_scratch` ; une
  variante `override` ne porte que des remplacements `overrides[].replace` : aucun format d'ajout
  n'existe). Un KPI dépend d'un mécanisme si un nœud de son graphe le porte, en amont de la sortie
  (les nœuds non reliés à `output` sont comptés à part). Une variante `override` dont le canonique
  (même `data_product.id`, document `kpi`) est dans l'ensemble lu est mesurée sur le graphe
  canonique où ses remplacements sont appliqués ; sinon ses nœuds de remplacement sont mesurés
  seuls, sans contrôle d'atteinte de la sortie, dans une ligne à part « variante sans canonique ».
- **Trois mécanismes.**
  1. *Dédoublonnage explicite* : un nœud `deduplicate`. Le rang se déduit de `keep` (premier ou
     dernier selon l'ordre déclaré) ; sinon « indéterminé ».
  2. *Rang fenêtré par entité* : une fonction de rang (`ROW_NUMBER`, `RANK`, `DENSE_RANK`,
     `NTILE`, `FIRST_VALUE`, `LAST_VALUE`, `NTH_VALUE`, `LAG`, `LEAD`) avec `PARTITION BY`, dans
     une expression de nœud (`compute`, `metric_op`, `temporal` en fenêtre), suivie ou non d'un
     filtre sur ce rang. La valeur de k se déduit du filtre (`= 1`, `= 2`, `<= k`…) ou de la
     fonction ; sinon « indéterminé ».
  3. *Séquence fournie par la source* : un filtre ou une jointure sur une colonne de source dont
     le rôle de séquence est **déclaré** (type, description ou nom figurant dans une liste
     configurable par `--sequence-columns`, par défaut une liste courte et documentée). Ce
     mécanisme est heuristique : la sortie le marque comme tel.
- **Sortie.** Par défaut un tableau Markdown agrégé, et `--format json` en option, sans aucun nom
  de fichier, de page, de nœud, de table ni de colonne : effectifs des documents lus, ignorés,
  illisibles ; KPI dépendant d'au moins un mécanisme ; effectif par mécanisme et par combinaison ;
  répartition de k (1, 2, 3+, indéterminé) et du sens (premier, dernier, indéterminé) ; version du
  script, présence ou non de SQLGlot. `--details` (désactivé par défaut) ajoute la liste des
  chemins concernés, pour un usage local ; le texte d'aide dit de ne pas la partager.
- **Code de sortie.** `0` si la mesure a tourné (même avec des fichiers ignorés), `2` sur usage
  invalide.

## Critères d'acceptation
1. Le script tourne sans `skifer_atlas` ni `skifer` importables (test en sous-processus avec un
   `PYTHONPATH` vide et un dossier temporaire).
2. Chaque mécanisme est détecté sur une page synthétique dédiée, avec k et le sens attendus, et
   n'est pas détecté sur un témoin proche (fenêtre sans `PARTITION BY`, `deduplicate` absent…).
3. La sortie par défaut ne contient aucun des noms présents dans les pages de test (test par
   recherche de chaque nom dans la sortie).
4. Le graphe de l'issue #270, rejoué hors dépôt, est compté une fois en dédoublonnage explicite,
   k = 1, sens « dernier » ; le résultat est consigné dans « Mise en œuvre ».
5. `ruff` et la suite `core` passent.

## Tests
`core/tests/test_mesure_rang_k.py` : pages synthétiques construites dans `tmp_path`, une par
mécanisme et par témoin ; sous-processus sans `skifer_atlas` ; absence des noms dans la sortie ;
YAML illisible et fichier non Atlas comptés sans échec ; avec et sans SQLGlot si le test peut le
masquer proprement.

## Dépendances
Aucune.

## Estimation
S. Incertitude : la détection de la séquence fournie par la source est heuristique par nature.

## Mise en œuvre

Chaque document compte une fois par mécanisme, par combinaison exacte et par classe de rang ou
de sens observée. Le premier terme de tri fixe le sens. Un décalage relatif (`LAG`, `LEAD`)
laisse le rang absolu indéterminé. Pour la séquence de source, les noms reconnus par défaut
sont `sequence`, `seq`, `row_num` et `row_number`. L’option `--sequence-columns` remplace cette
liste. Le type ou la description peuvent également déclarer le rôle de séquence.

### Graphe de l’issue #270

Version 1.0 · Lecture SQL SQLGlot

Lus 1 · Ignorés 0 · Illisibles 0

| Périmètre | Documents | Dépendants | Nœuds hors sortie | Dédoublonnage explicite | Rang fenêtré par entité | Séquence de source (heuristique) | Combinaisons observées (effectif) | k (1 / 2 / 3+ / indéterminé) | Sens (premier / dernier / indéterminé) |
|---|---|---|---|---|---|---|---|---|---|
| Graphe résolu | 1 | 1 | 0 | 1 | 0 | 0 | Dédoublonnage explicite (1) | 1 / 0 / 0 / 0 | 0 / 1 / 0 |
| Variante sans canonique | 0 | 0 | 0 | 0 | 0 | 0 | Aucune | 0 / 0 / 0 / 0 | 0 / 0 / 0 |

Le critère 4 est satisfait. Le document dépend du seul dédoublonnage explicite, avec k = 1 et le sens « dernier ».

### Espace d’exemple du dépôt

Version 1.0 · Lecture SQL SQLGlot

Lus 8 · Ignorés 5 · Illisibles 0

| Périmètre | Documents | Dépendants | Nœuds hors sortie | Dédoublonnage explicite | Rang fenêtré par entité | Séquence de source (heuristique) | Combinaisons observées (effectif) | k (1 / 2 / 3+ / indéterminé) | Sens (premier / dernier / indéterminé) |
|---|---|---|---|---|---|---|---|---|---|
| Graphe résolu | 8 | 0 | 0 | 0 | 0 | 0 | Aucune | 0 / 0 / 0 / 0 | 0 / 0 / 0 |
| Variante sans canonique | 0 | 0 | 0 | 0 | 0 | 0 | Aucune | 0 / 0 / 0 / 0 | 0 / 0 / 0 |
