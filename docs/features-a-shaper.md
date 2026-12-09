# Features à shaper

Liste des besoins repérés à l'usage, avant shaping. Une fois une feature shapée, elle reçoit un plan dans `docs/plans/` (et un ADR dans `docs/decisions/` si elle tranche quelque chose), puis sort de cette liste avec le numéro de son plan.

Pour chaque entrée : le problème constaté, l'état actuel, et les questions à trancher au shaping.

## 1. Retirer un espace de travail

Shapée le 5 décembre 2026 : plan 0039, ADR 0087.

## 2. Gérer les entités d'un espace

- Ajout : plan 0041, ADR 0089. Nom lisible : plan 0044, ADR 0092. Retrait d'une entité inutilisée : plan 0045, ADR 0093 (décisions du 8 décembre 2026).
- **Reste à shaper : renommer l'identifiant d'une entité.** Reporté par le propriétaire le 8 décembre 2026. Le nom lisible couvre l'affichage. Un renommage déplacerait les fichiers de déclinaisons, changerait leurs identifiants et romprait le lien avec l'historique local des comparaisons.

## 3. Moins de justifications à ressaisir

Shapée le 7 décembre 2026 : plan 0040, ADR 0088.

## 4. Entrepôt unifié : une connexion pour plusieurs entités, et le filtre de chaque entité

Décisions du 7 décembre 2026 :

1. Un point d'accès sans entité (« Groupe ») sert toutes les entités, et le point propre à une entité passe avant lui : plan 0042, ADR 0090.
2. Modifier (et retirer) un point d'accès depuis l'écran Connexions : plan 0043, ADR 0091.
3. Le périmètre d'une entité et son nom lisible arrivent ensemble, en un seul changement du format d'`atlas.yaml` : une entité devient un objet `{id, label, perimeter}`, avec compatibilité pour les listes actuelles. Le propriétaire n'a pas d'avis ; c'est la recommandation qui est retenue : plan 0044, ADR 0092.

Feature 4 livrée en 0.2.6.

## 5. Connecteur Microsoft Fabric

**Problème.** Le propriétaire a un espace Fabric à recetter et pensait la plateforme supportée. Atlas connaît le nom `fabric` (liste des plateformes, administration « Entra ID »), mais il n'a ni dialecte ni connecteur : l'écran Connexions affiche « Bientôt dans Atlas ». Le brief prévoit Fabric après Databricks et Snowflake, avec Entra ID (SSO Microsoft).

**État de l'art (recherche documentaire du 9 décembre 2026, sources Microsoft Learn)**

| Voie | Statut | Droits | Latence | Embarquable (PyInstaller, macOS et Windows) |
|---|---|---|---|---|
| **TDS** (port 1433, `*.datawarehouse.fabric.microsoft.com`) sur Warehouse et SQL analytics endpoint, T‑SQL | GA | Lecture (Viewer suffit) avec les droits de l'utilisateur | Probablement de l'ordre de la seconde (non mesurée) | `python-tds` : pur Python, communautaire, **non testé sur Fabric**. `mssql-python` (Microsoft, GA) : oui sous Windows ; sous macOS, il exige OpenSSL de Homebrew et macOS 14 ou 15 |
| **Livy** (Spark SQL sur Lakehouse), REST `api.fabric.microsoft.com` | Préversion, GA non confirmée | **Contributor** du workspace | 5 à 10 s, voire plusieurs minutes si un cluster doit démarrer | Oui (HTTPS) |
| API GraphQL | GA | Lecture | — | Oui, mais ce n'est pas du SQL : écartée |

- **OAuth** : une inscription d'application Entra publique, avec redirection `http://localhost` et PKCE. L'ID du client Azure CLI est **réservé** et ne doit pas être réutilisé. Selon la politique du tenant, un consentement admin est probable. TDS et l'API REST demandent deux jetons d'audiences différentes, obtenus à partir du même refresh token.
- **SQLGlot** : il existe un dialecte `fabric` (depuis la 26.30). Il faudra relever le minimum déclaré, aujourd'hui `>=25.0` alors que le verrou est en 30.26. Trois écarts silencieux sont à neutraliser par des gardes-fous :
  - `DATETRUNC(WEEK)` démarre la semaine le dimanche, il faut `ISO_WEEK` ;
  - `AVG` sur un entier renvoie un entier, il faut une conversion ;
  - la collation par défaut est sensible à la casse.

  Certaines fonctions ne sont pas traduites (`DAYOFWEEK`, `WEEKOFYEAR`, `ILIKE`) et devront être refusées.
- **Risque principal** : le port 1433 sortant est souvent bloqué en entreprise, alors que Databricks et BigQuery passent par HTTPS sur le port 443.

**Piste recommandée pour une V1** : TDS en lecture sur le Warehouse et le SQL analytics endpoint, avec le dialecte `fabric` et un jeton délégué de l'utilisateur. Le pilote serait `python-tds`, isolé derrière une interface, avec `mssql-python` en repli. On l'éprouverait d'abord par une **sonde réelle hors CI** sur l'espace Fabric du propriétaire (modèle de `test_databricks_real.py`), avant d'écrire les écrans. Le plan suivrait celui de BigQuery (plan 0037) : dialecte, connecteur, OAuth Entra, écrans, recette réelle.

**Sonde réelle du 9 décembre 2026** (espace Fabric du propriétaire, Lakehouse `nordis_es`, hors dépôt) :
- **OAuth Entra** : authorization code + PKCE, avec l'application « skifer atlas » inscrite par le propriétaire (client public, `http://localhost`, port ignoré). Scope `https://database.windows.net/user_impersonation offline_access` : jeton et refresh token reçus, avec un consentement utilisateur, sans admin. **Prérequis découvert** : dans un tenant qui n'a jamais utilisé Azure SQL, le principal de service « Azure SQL Database » (`022907d3-0f1b-48f7-badc-1ba6abab6d66`) n'existe pas (AADSTS650052). Un admin le crée une fois : `az ad sp create --id 022907d3-0f1b-48f7-badc-1ba6abab6d66`. Erreurs rencontrées pendant l'inscription : AADSTS500113, quand la plateforme « Applications mobiles et de bureau » manque.
- **Réseau** : le port 1433 est joignable depuis le poste du propriétaire.
- **Pilote** :
  - `python-tds` (pur Python) **fonctionne, avec deux corrections**. Fabric redirige la connexion (TDS routing) vers `hôte\instance`, et il faut faire comme les pilotes Microsoft : TCP et vérification TLS sur l'hôte seul, LOGIN7 avec le nom complet. Sans cela : erreur DNS, puis certificat refusé, puis connexion fermée. Sa vérification TLS du nom d'hôte appelle aussi une API retirée de `pyOpenSSL` (>= 24.3) : il faut la remplacer, par `cryptography`, plutôt que figer une ancienne version.
  - `mssql-python` (Microsoft) **échoue sous macOS** : il cherche OpenSSL 1.0, 1.1 ou 3.0 dans Homebrew, et le poste a OpenSSL 4. C'est rédhibitoire pour une application sans prérequis.
- **Fabric** : une base par Warehouse ou Lakehouse (`master`, `nordis_es`). **Les noms en trois parties entre bases sont refusés** : il faut se connecter à la base visée, que le point d'accès devra donc porter. Première connexion : 1 à 4 s (réveil) ; première requête : jusqu'à 7 s, puis 0,4 s environ.
- **Dialecte confirmé** sur le vrai moteur : `DATETRUNC(WEEK)` du 2026-12-09 donne le dimanche 2026-12-06, et `ISO_WEEK` le lundi 2026-12-07 ; `AVG` d'entiers donne un entier (1 pour 1 et 2) ; `COUNT_BIG` et la division en `FLOAT` sont corrects.
- Le Lakehouse contient les sorties d'un pipeline Skifer : `finance.fact_facturation`, `finance.dim_date`, `ventes.fact_commande`, etc. On peut y faire une comparaison réelle du revenu net.

**Réponses du propriétaire (9 décembre 2026)** : (1) Warehouse et Lakehouse ; (2) au plus simple : chaque client inscrit l'application dans son tenant, connexion en OAuth ; (6) espace de test fourni.

**Questions à trancher**
1. Quels éléments Fabric seront comparés : Warehouse, Lakehouse (par son SQL endpoint) ou SQL database ?
2. Qui inscrit l'application Entra : chaque client dans son tenant (comme le client OAuth Google de BigQuery), ou l'éditeur, en multi-tenant avec vérification d'éditeur ?
3. Un consentement admin du tenant est-il acceptable ?
4. Le port 1433 sortant est-il ouvert sur les postes cibles ?
5. Un pilote non supporté par Microsoft (`python-tds`) est-il acceptable, ou faut-il `mssql-python`, quitte à relever le macOS minimum à 14 ou 15 ?
6. Ton espace Fabric peut-il servir à la sonde réelle ? Il faut le nom du serveur SQL du Warehouse ou du Lakehouse, et un compte qui peut s'y connecter.
