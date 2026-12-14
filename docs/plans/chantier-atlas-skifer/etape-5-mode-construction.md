# Étape 5 — Le mode construction : Atlas émet un pipeline YAML strict

| | |
|---|---|
| **Projets concernés** | Atlas (l'essentiel) et Skifer |
| **Dépend de** | Pour un premier cas : le mode strict et `calc:` du plan 50 du moteur, présents sur sa branche. Pour la période fiscale : étape 3. Pour le verdict par action : le précontrôle du plan 49 (49.5) |
| **Taille** | L |
| **Statut** | Proposé le 8 décembre 2026, non shapé |
| **Origine** | Brief d'Atlas, §6 (mode construction). Plan rédigé par Claude ; l'idée d'une première sortie limitée vient de Codex |
| **Contre-revue** | Codex (`gpt-6.2-astra`), 8 décembre 2026 : corrections intégrées |

## Objectif

À partir d'une définition, Atlas émet un pipeline Skifer en YAML strict, sans SQL d'auteur et sans Python. C'est un seul fichier pour toutes les plateformes ; le moteur dit ensuite, pour chaque provider, s'il l'accepte.

À l'étape 1, Atlas exporte une **vue** : le SQL est déjà écrit, le moteur n'en voit que le résultat. Ici, il exporte la **recette** : le moteur la compile lui-même, la contrôle et peut la certifier.

## Constats

- **Le gabarit du moteur est fixe et ordonné.** Le compilateur assemble les jointures, applique `where`, projette `add_columns`, puis agrège (`skifer: src/skifer/core/sql_compiler.py`). Le graphe d'Atlas est libre. Des nœuds traduisibles un par un peuvent former un graphe intraduisible : un filtre qui dépend d'une colonne calculée ne se déplace pas dans `where`.
- **La correspondance, nœud par nœud**, au 8 décembre 2026, sur le chemin SQL portable du moteur :

| Nœud Atlas | Dans le pipeline du moteur | Verdict |
|---|---|---|
| Source | `tables` | Passe |
| Filtre | `filter`, `where` | Passe s'il est avant ou après les jointures ; le drapeau `nulls` d'Atlas doit être rendu explicitement |
| Jointure | `join` | Ne passe pas avec un contrôle de cardinalité requis : `check` est obligatoire dans Atlas, le moteur n'a pas ce contrôle |
| Calcul | `add_columns`, opérations du catalogue | Passe pour l'arithmétique (`calc:`) et les opérations communes |
| Dédoublonnage | `quality_checks.drop_duplicates_on` | Ne passe pas : Atlas exige une règle de choix (`keep.order_by`), et le compilateur SQL du moteur refuse `drop_duplicates_on` |
| Agrégation | `aggregate` | Passe, sauf `group_by: []` qu'Atlas admet et que le moteur rejette |
| Opération temporelle | — | Après l'étape 3 pour la période ; fuseaux et fenêtres absents |
| Union | — | Absente du chemin SQL ; un parcours Spark existe, qui refuse la publication certifiée |
| Référence à un KPI | — | Absent |
| Opération entre métriques | — | Absent |

- **Aucun KPI de l'espace Nordis n'est constructible aujourd'hui.** `revenu-net` exige un contrôle de jointure ; `panier-moyen` et `marge-brute` référencent un autre KPI ; `taux-de-service` se termine par une opération entre métriques.
- **Le mode strict refuse `expr:`.** Un nœud de calcul d'Atlas porte une expression SQL bornée (`model/functions.py` : arithmétique, comparaisons, logique, et onze fonctions). Une partie se traduit ; `NULLIF`, `TRY_CAST` et la logique composée n'ont pas d'équivalent aujourd'hui.
- **Le même YAML n'a pas le même verdict partout.** Sur la branche du plan 50, la division de `calc:` est conditionnelle sur DuckDB et refusée sur Fabric (`capability_matrix.py`). Le précontrôle du plan 49 distingue en plus trois actions : compiler, exécuter, publier.
- **Le lint du moteur ne regarde pas un document `kind: kpi`** : il choisit les pipelines par `tables` ou `partials`. Un graphe Atlas déposé tel quel dans un projet passerait sans être examiné.

## Ce qu'il faut faire dans Atlas

### A5.1 — Un premier cas qui passe

Écrire un KPI de démonstration qui entre dans le gabarit (source, filtre, calcul arithmétique, agrégation, sans contrôle de jointure requis). Les quatre KPI de Nordis servent de refus attendus. Ce premier cas n'attend ni le calendrier, ni les rules nommées, ni la fin des plans 49 et 50.

### A5.2 — Dire ce qui est constructible, sur le graphe entier

Pour chaque KPI, un verdict établi sur le graphe complet : ordre des opérations et disponibilité des colonnes, pas seulement type de chaque nœud. Le verdict nomme le nœud et la raison. Il est qualifié **par provider et par action**, à partir des capacités du moteur.

### A5.3 — Le générateur de pipeline

Pour un graphe constructible, écrire le pipeline YAML. Le SQL n'y apparaît nulle part : uniquement la grammaire des filtres et les opérations du catalogue. Un nœud non traduisible écarte tout le KPI ; pas de pipeline partiel.

### A5.4 — Traduire les expressions

Une table de correspondance entre le langage d'expression d'Atlas et le catalogue du moteur. Ce qui n'a pas d'équivalent est refusé avec son nom. Aucune expression ne passe en `expr:`.

### A5.5 — Les contrôles de qualité, sur la sortie et sur décision

Le check déclaratif du plan 50 (`violations`) compte des lignes sur la **sortie** contrôlée. Il ne peut pas vérifier un filtre déjà appliqué : une fois les factures non validées écartées, elles ne sont plus dans la sortie. Atlas ne propose donc que des prédicats vérifiables sur la sortie, et rien n'est émis sans décision du référent. Hors Spark, ce check reste refusé tant qu'il n'est pas qualifié sur la cible.

### A5.6 — La parité entre les deux compilateurs

Pour chaque KPI constructible, le SQL compilé par Atlas et le pipeline compilé par le moteur donnent les mêmes valeurs sur DuckDB. Le jeu couvre les valeurs nulles, un texte, un nombre et une date de frontière. Cette parité prouve le cas sur DuckDB, pas sur les autres cibles.

## Ce qu'il faut faire dans Skifer

### S5.1 — Rendre ses refus lisibles par Atlas

Atlas affiche « vue seulement » uniquement quand la vue de l'étape 1 est elle-même compilable avec les garanties demandées. Un refus de politique d'auteur ou de publication reste affiché comme tel. Le moteur fournit donc ses refus avec l'emplacement, le provider et l'action.

### S5.2 — Les extensions du gabarit, une par une

Chaque ligne « ne passe pas » ou « absent » du tableau est une demande au moteur. Aucune n'est engagée ici : chacune se décide à part, quand un KPI réel la réclame, avec sa ligne de matrice et sa parité.

## Décisions à prendre

1. **Le contrôle de cardinalité.** Recommandation : une jointure à contrôle requis reste hors du pipeline tant que le moteur ne sait pas le faire. La laisser passer sans contrôle ferait perdre une garantie sans le dire.
2. **Où va le pipeline émis.** Recommandation : dans le dossier d'export de l'étape 1, pour qu'un projet Skifer le reçoive en bloc.
3. **Ordre des extensions du moteur.** À décider sur les KPI réels du premier client, pas sur la liste.

## Terminé quand

- Le KPI de démonstration s'exporte en pipeline strict ; le moteur le compile sans `expr:` ni rule Python.
- Les quatre KPI de Nordis sont refusés, chacun avec son nœud et sa raison.
- La parité entre les deux compilateurs passe dans la CI, sur DuckDB.

## Dehors

- La création de la table : étape 6.
- Fusionner les deux compilateurs.
- Les déclinaisons par surcharge, tant que le canonique n'est pas couvert.

## Risques

- Deux compilateurs pour la même définition. La parité A5.6 est la seule garde ; sans elle, l'écart apparaîtra chez un client.
- Le plan 50 change le rendu des valeurs de filtre (50.12) alors qu'Atlas choisit un littéral numérique pour certaines valeurs de type inconnu. La parité doit éprouver texte, nombre et nul, en particulier sur un périmètre.
- Peu de KPI réels entreront dans le gabarit au début : aucun des quatre de Nordis aujourd'hui. Le verdict A5.2 le rend visible, et S5.2 dit quelle extension débloquerait lequel.
