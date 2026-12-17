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
