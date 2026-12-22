# Plan 0050 — Atlas contrôle la table servie par son certificat (Plan 51.17)

## Objectif
Pour un KPI exporté et publié par Skifer, Atlas dit, avec les droits de l'utilisateur, si la
table servie est certifiée, si son certificat couvre la définition relue, et si ses propres
lectures concordent avec les totaux de contrôle — ou que ce contrôle lui est indisponible.

## Contexte
Point 51.17 du Plan 51 du moteur (jalon D1). Côté moteur : certificat lié à la provenance
(51.15 : empreinte, niveau `view`/`pipeline`, cible, version du moteur) et totaux de contrôle
par entité (51.16 : scope `control_totals:read`, verdict `complete`/`partial`). Décision du
propriétaire (17 décembre 2026) : **variante A, locale** — Atlas lit le certificat et les
totaux avec les droits de l'utilisateur ; autorisé, il compare ; sinon il affiche « contrôle
indisponible (droits) », jamais « complet ». Un service Skifer qui comparerait pour un lecteur
non autorisé (variante B) est hors de ce plan.

## Périmètre
**Dedans** : lecture du registre de certification d'une table (DuckDB local et Databricks) au
travers des connecteurs d'Atlas ; vérification de la définition ; comparaison des comptes par
entité ; commande `atlas certificate check`, route API, et le résultat dans la comparaison.
**Dehors** : toute écriture (Atlas ne crée rien) ; Snowflake, Fabric, BigQuery (registre non
publié par le moteur sur ces cibles dans cette version) ; la variante B.

## Spécification
- **Lecture du registre.** Atlas fournit au `DeltaCertificationStore` du moteur l'interface de
  lecture qu'il attend (dernier run promu d'un dataset, résultats de contrôles d'un run,
  définition de contrat par hash) au-dessus de ses propres connecteurs SQL ; il ne réécrit ni le
  décodage des lignes ni le calcul des totaux (fonctions du moteur). Schéma du registre :
  `_skifer_certification` par défaut, paramétrable. Un refus de droits sur le registre se traduit
  en « indisponible (droits) », jamais en erreur opaque ni en « complet ».
- **Trois verdicts**, chacun avec sa raison :
  1. *Certificat* : `certifié` / `absent` / `expiré` (provenance différente de l'export de la
     définition relue : commit, hash de la définition, artefacts).
  2. *Définition* : `couverte` si la provenance du certificat cite le commit et le hash de la
     définition qu'Atlas relit ; sinon `différente`, avec le commit et la version certifiés.
  3. *Lecture* : Atlas compte, par valeur d'entité, les lignes de la sortie du KPI qu'il calcule
     lui-même sur la plateforme ; s'il peut lire les totaux certifiés, il rend `complète` ou
     `partielle` ; sinon `indisponible (droits)`. Aucun total n'est affiché à un utilisateur qui ne
     peut pas les lire ; un utilisateur autorisé voit les deux colonnes.
- **Surfaces** : `atlas certificate check <kpi> --table <fqn> --point <point d'accès>` (sortie
  texte et `--json`, codes de sortie `0` tout couvert et complet, `3` partiel ou différent,
  `4` indisponible, `1` erreur) ; route API équivalente ; la comparaison affiche les trois
  verdicts quand une table certifiée est désignée.

## Critères d'acceptation
1. Sur DuckDB local (registre DuckDB du moteur) : table certifiée, définition couverte, lecture
   complète ; puis un certificat expiré, une définition différente et une lecture partielle sont
   chacun signalés.
2. Un utilisateur sans droit sur le registre obtient « indisponible (droits) » et aucun total.
3. Databricks : le même contrôle par le connecteur Databricks, testé sur un faux serveur et en
   sonde réelle hors CI (`databricks` marker).

## Dépendances
Plan 0049 ; moteur épinglé sur un commit de `main` qui porte 51.15 et 51.16.

## Estimation
M. Incertitudes : correspondance exacte entre l'interface de lecture du registre du moteur et
les connecteurs d'Atlas ; le registre DuckDB du connecteur de référence.

## Mise en œuvre

Le contrôle utilise le moteur épinglé à `eabd9a4131205dfd702570c0307e4166a40d3dec` par `be6c9de`. Le backend de lecture fournit la promotion, le contrat par hash et les résultats de contrôles à `DeltaCertificationStore`. DuckDB lit le JSON des tables `runs`, `contracts` et `checks`. Databricks lit les colonnes de `materialization_runs`, `contract_definitions` et `check_results` avec le point et les identifiants du lecteur. La promotion retenue reste la même pendant le contrôle.

Les deux décisions de reprise s’appliquent à toutes les surfaces.

1. La référence vient de `write_export` au commit relu, avec la construction par défaut d’`atlas export` : le pipeline si le KPI entre dans le gabarit, la vue sinon. Si la provenance certifiée porte le niveau `view` et que ce défaut est le pipeline, Atlas réexporte en vue avant de comparer. Les options `--schema` (défaut `main`) et `--entities` (toutes par défaut) sont celles d’`atlas export`. Le nom de la table servie sert à chercher le certificat. Le texte et le JSON rappellent les options du réexport. Pour une publication exportée avec `main`, demander `reports` laisse la définition couverte et rend le certificat expiré.
2. En CLI, fournir exactement un point Databricks déclaré avec `--point` ou un fichier DuckDB avec `--duckdb`. Le fichier s’ouvre avec `read_only=True`. L’API accepte exclusivement le point déclaré.

La provenance est validée par `get_certified_provenance`. La comparaison des artefacts porte sur le chemin, le rôle et le SHA-256. La population vient de la définition certifiée et `control_totals_for_run` du moteur vérifie et somme sa matrice. Atlas compte la sortie du SELECT réexporté. Une mesure illisible ou un refus de droits rend la lecture indisponible. Les totaux sont renvoyés uniquement après lecture réussie. La CLI et l’API de comparaison exposent le contrôle à la demande. Le guide de style §10.5 ne spécifie ni la désignation d’une table certifiée ni la présentation de ces trois verdicts dans l’écran.

Dans les tests Atlas, `publication_definition` relie le pont à l’export réel. `DeltaCertificationStore.register_contract`, `append_run_event` et `append_check_results` écrivent le registre de test. La recette complémentaire, exécutée avec le pilote DuckDB installé dans l’environnement du moteur, publie le miroir avec `publish_certified` et retrouve A = 2 et B = 1 des deux côtés. Le test de la route utilise le protocole HTTP du faux warehouse Databricks. La sonde hors CI `tests/test_databricks_real.py::test_published_atlas_certificate` requiert une publication existante, les variables de connexion de la recette Databricks et `ATLAS_CERTIFICATE_SPACE`, `ATLAS_CERTIFICATE_KPI`, `ATLAS_CERTIFICATE_TABLE`. Les paramètres facultatifs sont `ATLAS_CERTIFICATE_SCHEMA`, `ATLAS_CERTIFICATE_ENTITIES` et `ATLAS_CERTIFICATE_REGISTRY`.
