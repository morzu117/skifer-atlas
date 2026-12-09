# ADR 0094 — Connecteur Microsoft Fabric : TDS, OAuth Entra par client, semaine ISO

Date : 2026-12-09 · Statut : **acceptée** (plan 0046)

## Contexte

La feature 5 de `docs/features-a-shaper.md` relate la recherche documentaire et la sonde réelle du 9 décembre 2026 sur l'espace Fabric du propriétaire. Fabric n'expose aucune API REST publique qui exécute du T‑SQL ad hoc. La voie Livy (Spark SQL) demande le rôle Contributor, reste en préversion et peut attendre plusieurs minutes. Le pilote Microsoft `mssql-python` exige sous macOS OpenSSL 1.x ou 3.0, installé par Homebrew : c'est rédhibitoire pour une application sans prérequis.

## Décision

- **Voie** : TDS sur le point de terminaison SQL du Warehouse et du Lakehouse (`*.datawarehouse.fabric.microsoft.com:1433`), en lecture seule, avec les droits de l'utilisateur (rôle Viewer suffisant).
- **Pilote** : `python-tds`, en pur Python et donc embarquable par PyInstaller sur macOS et Windows, avec deux corrections portées par Atlas :
  - **redirection TDS** : Fabric renvoie `hôte\instance`. TCP et vérification TLS se font sur l'hôte seul, et LOGIN7 porte le nom complet, comme dans les pilotes Microsoft ;
  - **vérification TLS du nom d'hôte** réécrite avec `cryptography`, sans dépendre de l'API retirée de `pyOpenSSL`. TLS est toujours vérifié avec le magasin de certificats `certifi`.

  La version de `python-tds` est fixée. La correction de la redirection sera proposée en amont au projet après sa mise en œuvre dans Atlas (accord du propriétaire le 9 décembre 2026). La PR publique lui sera montrée avant publication.
- **OAuth** : authorization code + PKCE, avec l'**application Entra inscrite par chaque client dans son tenant** (client public, plateforme « Applications mobiles et de bureau », `http://localhost`, port ignoré). Le point d'accès porte `tenant_id` et `oauth_client_id`. Il n'y a pas de secret. Le scope est `https://database.windows.net/user_impersonation offline_access`. On n'utilise jamais un identifiant de client d'un autre outil, comme Azure CLI. Les prérequis du tenant sont décrits dans `docs/guides/fabric-mode-operatoire.md`.
- **Point d'accès** : il désigne **une base**, le Warehouse ou le Lakehouse, parce que Fabric refuse les noms en trois parties entre bases.
- **Dialecte** : `fabric` de SQLGlot. Le minimum déclaré passe à `>=26.30`. Trois garde-fous s'ajoutent :
  - **semaine ISO** (lundi), `DATETRUNC(ISO_WEEK, …)`, partout dans Atlas (décision du propriétaire) ;
  - **moyenne** convertie en décimal ou en flottant, `AVG` d'entiers restant entier en T‑SQL ;
  - refus par `NotCompilable` de ce que SQLGlot ne traduit pas fidèlement (`DAYOFWEEK`, `WEEKOFYEAR`, `ILIKE`…).

  La collation de Fabric, binaire et sensible à la casse, est signalée dans le résultat d'une comparaison quand une jointure ou un filtre porte sur du texte.

## Conséquences

- Fabric s'ajoute aux plateformes supportées sans rien installer sur le poste. Le port 1433 sortant doit être ouvert, alors que Databricks et BigQuery passent par HTTPS.
- Chaque client inscrit une application Entra. Un tenant qui n'a jamais utilisé Azure SQL doit créer une fois le principal de service « Azure SQL Database ».
- La dépendance à `python-tds`, qui n'est pas supporté par Microsoft, est isolée derrière l'interface des connecteurs. On pourra la remplacer si un pilote officiel devient embarquable.
