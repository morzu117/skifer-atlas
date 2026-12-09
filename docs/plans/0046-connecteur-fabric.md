# Plan 0046 — Connecteur Microsoft Fabric

## Objectif
Comparer des déclinaisons sur Microsoft Fabric (Warehouse et Lakehouse), avec les droits de l'utilisateur, comme sur Databricks, Snowflake et BigQuery.

## Contexte
Feature 5 de `docs/features-a-shaper.md` : recherche documentaire et sonde réelle du 9 décembre 2026, réponses du propriétaire. Décision : ADR 0094. Mode opératoire du client : `docs/guides/fabric-mode-operatoire.md`. Ce plan suit le modèle du plan 0037 (BigQuery).

## Périmètre
**Dedans** : dialecte `fabric`, connecteur TDS (`python-tds` corrigé), OAuth Entra, écrans, sonde réelle hors CI, recette d'une comparaison réelle.
**Dehors** : SQL database in Fabric ; Livy ou Spark SQL ; client Entra multi-tenant ; écriture vers Fabric ; Linux.

## Décisions du propriétaire (9 décembre 2026)
1. Warehouse et Lakehouse.
2. Au plus simple : chaque client inscrit l'application Entra ; la connexion est en OAuth.
3. Le mode opératoire du client est rédigé avec précision.
4. Correction de la redirection d'abord dans Atlas, puis proposée en amont à `python-tds` (PR publique montrée avant publication).
5. Semaine ISO (lundi) partout.
6. Espace Fabric de test fourni (Lakehouse `nordis_es`).

## Découpage
Un point = une PR, fusionnée sur une CI verte avant d'ouvrir la suivante.

| Point | Objet | Ressource réelle |
|---|---|---|
| 1 | Dialecte `fabric` et garde-fous | non |
| 2 | Connecteur TDS, champs du point d'accès, faux serveur, sonde réelle hors CI | Espace Fabric du propriétaire |
| 3 | OAuth Entra, `connections.py`, écrans | Application « skifer atlas » du propriétaire |
| 4 | Recette réelle d'une comparaison Revenu net sur `nordis_es`, ajustements | Espace Fabric du propriétaire |

## Spécification

### Point 1 — dialecte
- `fabric` entre dans `compile.DIALECTS`. SQLGlot passe à `>=26.30` dans `core/pyproject.toml`.
- Chaque règle déjà posée pour les autres moteurs a sa forme Fabric : échec volontaire de la garde de cardinalité, division, début de semaine ISO (`DATETRUNC(ISO_WEEK, …)`, et la règle de l'ADR 0025 alignée sur ISO), tri des nulls, agrégats distincts en fenêtre, `TRY_CAST`, heure murale d'une colonne horodatée (ADR 0034 et 0036), `TOP` pour la borne de lignes, `COUNT_BIG`.
- `AVG` : l'argument est converti en `DECIMAL` ou `FLOAT`, selon le type d'origine, pour que la moyenne d'entiers ne soit pas tronquée.
- Ce que SQLGlot ne traduit pas fidèlement est refusé par `NotCompilable`, avec le nœud et la raison : `DAYOFWEEK`, `WEEKOFYEAR`, `ILIKE` et équivalents. Rien n'est traduit en silence.
- Aucune exécution Fabric en CI : les tests portent sur le SQL produit, sa relecture par SQLGlot en `fabric`, et, quand la formule est portable, son exécution sur DuckDB après traduction.
- `_selftest` du binaire figé charge `sqlglot.dialects.fabric` et `sqlglot.dialects.tsql` (PyInstaller).

### Point 2 — connecteur
- `connectors/fabric.py` : `python-tds` en version fixée, avec les deux corrections de l'ADR 0094 : redirection `hôte\instance` (TCP et TLS sur l'hôte, LOGIN7 avec le nom complet) et vérification TLS par `cryptography`. TLS est toujours vérifié avec `certifi`. Le jeton est passé par `access_token_callable` et n'apparaît dans aucun message.
- Point d'accès `fabric` : `host` (serveur SQL `*.datawarehouse.fabric.microsoft.com`, ou une boucle locale pour le faux serveur), `database` (obligatoire), `schema`, `tenant_id`, `oauth_client_id`. Les champs des autres plateformes sont refusés ; les autres plateformes refusent les champs Fabric.
- Requête agrégée bornée (`max_rows + 1`), délai et annulation (fermeture de la connexion). Types convertis : `int`, `bigint`, `decimal` (Decimal), `float`, `bit`, `date`, `datetime2` ; types non agrégeables refusés (`query_failed`).
- Erreurs : jeton refusé → `AuthRejected` ; base ou objet absent → `platform_not_found` ; droits → `platform_forbidden` ; port injoignable → `platform_unreachable` avec un message qui cite le port 1433.
- Faux serveur TDS en CI : soit un vrai SQL Server en conteneur sur les runners Linux, soit un faux minimal qui couvre la redirection. Le choix revient à la mise en œuvre et est justifié dans la section « Mise en œuvre ».
- Sonde réelle hors CI : `core/tests/test_fabric_real.py`, marqueur `fabric`, sur le modèle de `test_databricks_real.py`. SQL compilé des fixtures du plan 0007, exécuté sur le Lakehouse de test et comparé à DuckDB. Le jeton est fourni par l'environnement (`ATLAS_FABRIC_TOKEN`), obtenu par la sonde OAuth.
- `fabric` n'entre pas encore dans `SUPPORTED_PLATFORMS` : sans authentification (point 3), l'écran ne le propose pas.

### Point 3 — OAuth Entra et écrans
- Points d'entrée Entra du tenant déclaré (`https://login.microsoftonline.com/<tenant_id>/oauth2/v2.0/authorize` et `/token`), PKCE S256, retour sur `http://localhost:<port>` avec écoute sur 127.0.0.1, scope de l'ADR 0094. Il n'y a pas de secret.
- Jetons au coffre local, par espace et par point d'accès ; rafraîchissement, révocation et états de l'écran Connexions comme pour Databricks et BigQuery.
- Erreurs Entra traduites avec le renvoi vers le mode opératoire : AADSTS650052, 500113, 7000218, 65001.
- `fabric` entre dans `SUPPORTED_PLATFORMS`. Le panneau « Nouveau point d'accès » propose le serveur, la base, le schéma, l'entité, le tenant et l'ID d'application, avec le bouton « Se connecter avec Microsoft ».

### Point 4 — recette réelle
- Une comparaison Revenu net sur `nordis_es` (`finance.fact_facturation`, `finance.dim_date`), de bout en bout depuis l'écran, contre le canonique.
- Les écarts trouvés donnent chacun une issue et un correctif avec un test qui échoue sans lui.
- Ensuite, la PR en amont vers `python-tds` pour la redirection, montrée au propriétaire avant publication.

## Critères d'acceptation
1. Tout document des fixtures du plan 0007 qui se compile en Databricks se compile en Fabric, ou rend `not_compilable` avec le nœud et la raison. Le SQL produit se relit en `fabric`.
2. Semaine ISO, moyenne convertie et refus des fonctions non traduites : un test chacun. Sur le vrai moteur, la semaine du 2026-12-09 démarre le 2026-12-07.
3. Le connecteur contre le faux serveur : `test`, requête agrégée, redirection `hôte\instance`, `result_too_large`, délai, annulation, jeton refusé, base absente, jeton masqué.
4. L'OAuth contre un faux Entra : connexion, rafraîchissement, révocation, refus (dont AADSTS650052 traduit), port occupé ; aucun jeton hors du coffre.
5. Une comparaison Revenu net sur Fabric s'exécute et se réconcilie.
6. Recette réelle : même résultat que DuckDB sur le Lakehouse de test.
7. Le binaire figé se connecte et exécute sur Fabric (`_selftest`).

## Tests
- Unitaires : formes SQL par règle, conversions de types, correction de la redirection, vérification TLS, machine d'états OAuth.
- Intégration : faux serveur TDS et faux Entra ; parcours Playwright de l'écran Connexions.
- Réels, hors CI : marqueur `fabric`.

## Dépendances
0007, 0008, 0009, 0016, 0018, 0037 ; ADR 0025, 0034, 0036, 0094.

## Estimation
**L**. Incertitudes :
- faux serveur TDS en CI ;
- latence de réveil de Fabric (1 à 7 s), à refléter dans les délais ;
- stabilité de `python-tds` ;
- port 1433 chez les clients.

## Mise en œuvre

### Point 1 — dialecte (9 décembre 2026)

Le compilateur cible `fabric` avec SQLGlot >= 26.30 ; les dialectes Fabric et T-SQL
sont chargés par le selftest et inclus explicitement dans la spec PyInstaller. La garde
utilise un cast en entier qui échoue, les comptages utilisent `COUNT_BIG`, et SQLGlot
produit `TOP`, `TRY_CAST`, le tri des NULL par `CASE` et `DATETIME2` pour l'heure murale.
Les sources horodatées sont lues comme heures murales ; les conversions entre fuseaux
IANA sont refusées, faute de correspondance fiable avec les noms de fuseaux T-SQL.

La semaine utilise `DATETRUNC(ISO_WEEK, ...)`. Les formes existantes des quatre autres
moteurs donnent le lundi dans les tests traduits vers DuckDB. Pour `AVG`, Fabric convertit
l'argument entier ou booléen en `FLOAT` pour éviter la troncature entière. Les arguments
décimaux et flottants gardent leur type ; le type inconnu est converti en `FLOAT` par
prudence, car il pourrait être entier. `STDEV` et `APPROX_COUNT_DISTINCT` sont nommés
explicitement.

Sont refusés avec le nœud : `ILIKE`, `DAYOFWEEK`, `WEEKOFYEAR`, `WEEK` et équivalents,
`DIV` (SQLGlot passe par un flottant), les expressions booléennes projetées, les agrégats distincts et approximatifs en
fenêtre, les cadres `RANGE`, les conversions de fuseau IANA et les dates à format
personnalisé. `DAYOFWEEK` et `WEEKOFYEAR` sont déjà hors de la liste blanche générale.
Les tests relisent les SQL en Fabric et exécutent les expressions portables sur DuckDB.
SQLGlot traduit `ISO_WEEK` littéralement, que DuckDB ne reconnaît pas : le test y
substitue `WEEK`, dont DuckDB définit le début au lundi. Le test de semaine échoue si
`ISO_WEEK` est remplacé par `WEEK`. La recette sur Fabric reste au point 4.

### Point 2 — connecteur TDS

Le connecteur utilise `python-tds==1.17.1`, avec `pyOpenSSL` pour le transport et
`certifi` pour la chaîne de confiance. La validation du nom utilise `cryptography` :
SAN DNS prioritaire, CN seulement en l'absence de SAN, joker sur une étiquette entière.
Les adaptations du pilote ont des espaces de noms propres à Fabric : aucun remplacement
global de `socket` ou de la validation TLS. TCP, SNI et certificat utilisent l'hôte seul ;
le nom complet redirigé reste dans LOGIN7. Le budget de connexion est de 30 secondes,
sans le premier essai réduit à 8 % du budget du pilote. Le délai global et l'annulation
ferment la connexion ; une connexion encore en cours est fermée dès son retour.

La connexion cible la base déclarée ; une source à trois parties qui désigne une autre
base est refusée avec un conseil de déclinaison. La borne est appliquée au SQL et à la
lecture. Les erreurs et types sont traduits par le connecteur, qui reçoit le jeton en
mémoire et n'est pas encore proposé par les écrans.

La CI utilise des faux DB-API et les points internes du pilote en mémoire : un serveur
TDS en réseau supposerait de réimplémenter suffisamment de PRELOGIN, TLS, LOGIN7 et
redirection pour servir surtout à tester le faux lui-même. La sonde réelle hors CI
exécute les fixtures chargées avec DuckDB sous forme de sous-requêtes inline, sans
créer ni modifier d'objet sur le point SQL Lakehouse en lecture seule. L'outil OAuth
transmet son jeton uniquement à la commande enfant dans son environnement.

Pour le critère 7, `_selftest` vérifie hors réseau la disponibilité TLS de python-tds,
le chargement des CA certifi et la validation du nom d’un certificat X.509 généré en mémoire.
La connexion réelle du binaire à Fabric reste à vérifier lors de la recette.

### Point 3 — OAuth Entra et écrans

Le flux Entra réutilise la gestion des retours OAuth et du port 8020, avec PKCE S256,
client public sans secret, sélection du compte et scope Azure SQL. Le coffre lie le jeton
à l'espace, au point, au serveur, au tenant et au client ; la révocation est locale. Une
surcharge d'URL réservée à la boucle locale permet les tests avec un faux Entra. Les cinq
codes AADSTS donnent la cause et l'étape du mode opératoire. Le panneau Fabric et les
propositions de modification et de retrait reprennent les champs du point d'accès.
