# Étape 3 — Le calendrier fiscal interprété par Skifer

| | |
|---|---|
| **Projets concernés** | Skifer (l'essentiel) et Atlas (le jeu de parité, la validation à l'export) |
| **Dépend de** | Rien pour démarrer. La recette avec un vrai export attend l'étape 1 |
| **Taille** | M |
| **Statut** | Proposé le 8 décembre 2026, non shapé |
| **Origine** | Décision du propriétaire du 8 décembre 2026. Plan rédigé par Claude, hors de l'idéation en binôme |
| **Contre-revue** | Codex (`gpt-6.2-astra`), 8 décembre 2026 : corrections intégrées |

## Objectif

Skifer sait rattacher une date civile à sa période fiscale, à partir d'un calendrier défini dans Atlas. Il l'interprète, il ne le définit pas.

## La règle

> « Mois fiscal est une définition dans Atlas selon les spécificités du marché local. Skifer devra l'interpréter à un moment, mais ne doit pas le définir. »

Conséquence : un calendrier a un seul auteur, Atlas. Dans un projet Skifer alimenté par Atlas, les fichiers de calendrier viennent de l'export et ne s'éditent pas à la main.

## Constats

- **Le moteur ne fait qu'une moitié de la conversion.** `skifer: src/skifer/semantic/calendar.py` lit un calendrier (`parse_calendar`) et traduit une période nommée en bornes de dates (`resolve_period`), pour filtrer une requête sémantique. Rien ne rattache chaque ligne à sa période. Le pipeline n'a que `to_date` pour le temps.
- **Atlas le fait dans son compilateur, avec trois comportements selon le grain** (`compile/builder.py`, `_period`) :
  - le grain demandé est celui du calendrier : jointure sur les bornes, incluses, et la valeur rendue est le début de la période ;
  - le grain demandé est plus fin et les périodes s'y alignent : la date est tronquée à ce grain civil ;
  - sinon : refus (`calendar_grain_unsupported`).
- **L'exemple Nordis est le deuxième cas.** Le calendrier `fiscal-nordis` définit des trimestres, `revenu-net` demande un mois. Pour le 15 février 2026, Atlas rend le 1er février, alors que le trimestre commence le 1er janvier.
- **Atlas contrôle qu'aucune date ne tombe hors calendrier** (`_coverage`). Les dates nulles sont exclues de ce contrôle.
- **Les deux parseurs diffèrent au-delà de la clé.** Le moteur exige des noms de période uniques, utilisables comme identifiants SQL, et des dates ISO en chaînes. Atlas contrôle les chevauchements ; le moteur, qui cherche par nom, ne les interdit pas.
- **Le calendrier du marché local se choisit dans Atlas.** Une déclinaison peut surcharger `semantics.calendar` (`model/variants.py`). Le moteur, lui, charge le calendrier que nomme le modèle racine.
- **La preuve du moteur ne porte pas le calendrier.** La clé et la version figurent dans le plan d'une requête par période nommée, pas dans la preuve sérialisée (`skifer: src/skifer/semantic/evidence.py`).

## Ce qu'il faut faire dans Skifer

### S3.1 — Une opération de pipeline « période »

Une opération déclarative qui, pour une colonne de date, un calendrier `{clé, version}` et un **grain**, rend la période. Elle reproduit les trois comportements d'Atlas. Elle entre dans le catalogue comme les autres : IR, compilateur SQL, backend Spark, JSON Schema.

### S3.2 — SQL d'abord, et la preuve par la parité

Le calendrier est compilé dans la requête, puis rendu dans le dialecte de la cible. L'opération reçoit sa ligne dans la matrice des capacités. Sans parité exécutée (Spark DataFrame, Spark SQL compilé, cible), elle est refusée hors Spark ; un statut `conditional` exige un motif précis (ADR 0001 du moteur).

### S3.3 — Le calendrier dans la preuve sérialisée

La clé et la version du calendrier utilisé figurent dans la preuve d'une réponse, y compris quand la période a été calculée dans le pipeline et qu'aucune période nommée n'est demandée à la lecture.

### S3.4 — Vérifier la version chargée

Le moteur vérifie que le calendrier chargé porte la version que l'export a nommée. Aucune de ses commandes ne crée ni ne modifie un calendrier.

## Ce qu'il faut faire dans Atlas

### A3.1 — Un jeu de parité

Un jeu de données et ses résultats attendus, écrits à la main, que les deux projets exécutent. Il couvre les trois comportements (période déclarée, grain civil plus fin aligné, grain refusé), le premier et le dernier jour d'une période, une date hors calendrier et une date nulle. Le cas du 15 février de Nordis en fait partie.

### A3.2 — Valider le calendrier à l'export

L'export vérifie les contraintes des deux parseurs : noms de période uniques et utilisables par le moteur, dates ISO, pas de chevauchement. Un calendrier qui rendrait l'attribution d'une date ambiguë est refusé. Renommer la clé ne suffit pas.

### A3.3 — Exporter le calendrier effectif du marché

Pour une entité, l'export nomme le calendrier réellement appliqué, surcharge comprise, avec sa version.

## Décisions à prendre

1. **Date hors de toute période.** Recommandation : l'exécution échoue, comme le contrôle de couverture d'Atlas. Une valeur nulle silencieuse ferait disparaître des lignes d'un total.
2. **Nom de la période.** Atlas rend une date. Le nom (`FY2026_Q1`) peut être une seconde colonne, sur demande d'un lecteur.

## Terminé quand

- Un pipeline Skifer rattache une date à sa période, sur Spark et sur DuckDB, avec le même résultat.
- Le jeu de parité passe dans la CI des deux projets, cas du 15 février compris.
- La preuve sérialisée d'une réponse porte la clé et la version du calendrier.

## Dehors

- **Plusieurs calendriers dans une même sortie**, un par marché. Un modèle sémantique n'en accepte qu'un. La promesse de cette étape vaut pour une sortie à un seul calendrier.
- Les conversions de fuseau et de format, les fenêtres glissantes : l'autre moitié du nœud temporel d'Atlas.
- Toute saisie de calendrier dans le moteur.

## Risques

- Deux implémentations de la même conversion. Sans le grain et le calendrier effectif dans le contrat, elles peuvent lire le même fichier et placer la même date dans deux périodes différentes. Le jeu de parité est la seule garde.
