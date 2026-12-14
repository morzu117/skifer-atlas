# Étape 6 — Publication et contrôle

| | |
|---|---|
| **Projets concernés** | Un projet Skifer (la publication), puis Atlas (le contrôle) |
| **Dépend de** | Publier la **vue** par Spark : étape 1 et un projet Skifer. Publier la **recette** : étape 5. Le même notebook sur toutes les cibles : plans 49 (49.7) et 50 (50.8, 50.9) du moteur |
| **Taille** | L |
| **Statut** | Proposé le 8 décembre 2026, non shapé. Le plus lointain des sept |
| **Origine** | Idéation en binôme, rangs 3, 4, 7 et 8 |
| **Contre-revue** | Codex (`gpt-6.2-astra`), 8 décembre 2026 : corrections intégrées |

## Objectif

Une table réelle existe, fabriquée par Skifer à partir de la définition d'Atlas. Atlas vérifie qu'elle calcule encore ce que dit la définition, et sait qui s'en sert avant d'en changer la version.

## Qui fait quoi

Atlas ne crée rien. La publication est le travail d'un **projet Skifer**, à côté d'Atlas : il reçoit le dossier exporté, crée la vue, choisit son provider et exécute. Atlas revient ensuite, en lecture, avec les droits de l'utilisateur.

## Constats

- **Aucune publication issue d'Atlas n'est connue.** La fixture du moteur ne prouve aucune table déployée.
- **Le chemin Spark est ouvert dès l'étape 1.** Le pont exporté peut alimenter une publication gouvernée sur Spark, si le projet Skifer a créé sa vue, configuré son monitor et son registre de certification.
- **Hors Spark, la publication certifiée n'existe pas encore.** Le connecteur de SQL warehouse Databricks de la branche du plan 49 refuse l'écriture de tables ; le pilote de publication certifiée hors Spark (49.11) vise DuckDB.
- **Le moteur ne voit pas l'amont d'une vue.** Son contrôle de certification porte sur la table que le modèle déclare (`skifer: src/skifer/semantic/dependencies.py`). Si la vue d'Atlas cache une jointure entre deux sources, il ne les découvre pas.
- **Atlas connaît les sources, pas leur exécution.** `Compiled.sources`, `checked` et `bypassed` sont remplis à la **compilation** : ils disent quelles gardes sont inscrites dans le SQL, pas qu'elles ont tourné.
- **Le hash d'une métrique ne couvre pas la formule derrière la vue** (`skifer: src/skifer/semantic/evidence.py`). Une formule modifiée dans Atlas peut laisser ce hash intact.
- **Une table publiée ne se compare pas « comme une déclinaison ».** La comparaison d'Atlas rebranche le canonique sur les sources d'une déclinaison (`compare/rebind.py`) ; une table déjà agrégée n'a plus les colonnes sources.
- **L'espace bouge sans nouvelle version du KPI.** Une entité, son périmètre ou un point d'accès peuvent changer (plans 0041 à 0044). Pour reproduire un chiffre, il faut la révision Git de l'espace, pas seulement la version du KPI.
- **Une `row_policy` ne protège que la lecture par le planner sémantique.** Elle ne restreint ni la lecture directe de la table promue, ni une metric view.

## Ce qu'il faut faire dans un projet Skifer

### S6.1 — Recevoir et exécuter l'export

Le projet reçoit le dossier d'Atlas, crée la vue nommée et résout les sources physiques. Sur Spark d'abord. Le même notebook avec le seul paramètre de provider attend 49.7 et 50.8 ; un projet échafaudé par le kit attend aussi 50.9.

### S6.2 — Publier et certifier

Staging, contrôles, promotion ou quarantaine, par le parcours existant du moteur. Le modèle de consommation pointe vers la table promue, pas vers la vue.

### S6.3 — Rattacher la provenance à la promotion

Le moteur rattache la révision d'Atlas et l'exécution des contrôles à la promotion effective, puis les rend dans la preuve d'une réponse, avec la cible physique et le run. La preuve dit aussi jusqu'où va la garantie : les sources en amont de la vue ne sont pas certifiées par le moteur.

## Ce qu'il faut faire dans Atlas

### A6.1 — Comparer le canonique à la table servie

Un mode de comparaison nouveau : d'un côté le canonique calculé sur ses sources, de l'autre la lecture de la table promue, puis la réconciliation par cellule existante (`compare/reconcile.py`). Pour attribuer un écart à une ancienne formule, il faut le **même état des données** des deux côtés : une période peut avoir reçu des corrections depuis la publication.

### A6.2 — Montrer ce qui dépend d'un KPI ou d'une entité

Une publication active apparaît dans l'onglet Dépendances de la fiche et dans la liste qui retient le retrait d'une entité (plan 0045). Voir la décision 4 : il faut dire qui inscrit cette référence et qui la retire.

### A6.3 — L'usage avant de changer une version

L'onglet Dépendances lit un résumé d'usage exporté par le moteur : quelles métriques sont interrogées, par quelle classe de consommateur. L'événement d'usage du moteur n'enregistre ni question ni valeur de filtre ; ce résumé ne nomme donc pas les dashboards un par un.

### A6.4 — Recevoir les candidates et les formules divergentes

Le moteur sait qu'une mesure de repli a été demandée plusieurs fois (plan 44) et repère deux formules différentes sous le même alias (analyseur). Atlas les reçoit comme des cas à arbitrer. Ces deux sources contiennent des données sensibles : une candidate garde sa question d'origine expurgée, une occurrence de l'analyseur sérialise le SQL et ses valeurs. L'expurgation doit être vérifiable **avant** l'export vers Atlas.

## Décisions à prendre

1. **Quel projet Skifer porte la première publication.** Un dépôt de démonstration existe (`skifer-demo`) ; à confirmer.
2. **Qui a le droit de lire une sortie Groupe.** Sans avis pour l'instant. À trancher avant S6.2. La décision doit couvrir tous les accès réellement ouverts : planner sémantique, lecture directe de la table, metric view.
3. **Quels cas réels existent déjà** pour A6.3 et A6.4. Les dépôts établissent les mécanismes, pas leur fréquence. Sans cas, ces deux points attendent.
4. **Qui inscrit, met à jour et retire la référence d'une publication** dans l'espace. Atlas la lit ; personne n'est désigné pour l'écrire après une promotion. Recommandation : le parcours de publication la déclare par une proposition dans l'espace, pour qu'elle suive la gouvernance.

## Terminé quand

- Une table certifiée existe sur Databricks, fabriquée à partir d'un export d'Atlas, et sa preuve rend la révision de l'espace.
- Atlas compare le canonique à cette table et affiche un écart quand la formule a changé sans nouvelle publication.

## Dehors

- **BigQuery comme cible du moteur.** GCP n'est pas une cible de Skifer aujourd'hui ; Atlas ne sait compiler pour BigQuery que pour ses comparaisons. À ouvrir à part si le besoin se confirme.
- Le mode planifié et les comptes de service (brief d'Atlas, §12).
- Toute écriture d'Atlas sur une plateforme.

## Risques

- Prendre une ancienne comparaison réussie pour un certificat courant.
- Une référence de publication absente de l'inventaire, ou périmée et qui bloque indéfiniment le retrait d'une entité.
- Exporter, avec les candidates ou les formules divergentes, des questions, du SQL ou des valeurs confidentielles.
