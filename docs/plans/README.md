Plans spec-driven, un par fichier, numérotés (voir docs/KICKOFF.md). Analyse préalable : `docs/analysis.md`.

Statut : plans validés le 30 octobre 2026, développement lancé par le plan 0001.

| Plan | Titre | Livrable observable | Dépend de | Taille |
|---|---|---|---|---|
| 0001 | Modèle des dix nœuds et YAML versionné | `atlas validate`, `atlas schema` | — | M |
| 0002 | Validation de graphe, variantes, normalisation | `atlas check / resolve / normalize / fingerprint` | 0001 | M |
| 0003 | Diff structurel et classification | `atlas diff` | 0001, 0002 | L |
| 0004 | Extraction SQL → graphe | `atlas extract`, démo extraction + diff | 0001–0003 | L |
| 0005 | Espaces, dépôt Git, catalogue indexé | API catalogue, versions, dépendances | 0001, 0002 | M |
| 0006 | Propositions et gouvernance | API propositions (branche + PR), décompte des validations | 0003, 0005 | L |
| 0007 | Compilation SQL multi-dialecte | `atlas compile`, `atlas run` (DuckDB) | 0001, 0002 | L |
| 0008 | Coffre de secrets et connecteur Databricks | API connexions, OAuth, test, requête agrégée | 0005 | L |
| 0009 | Comparaison chiffrée et historique DuckDB | `atlas compare`, API comparaisons | 0003, 0007, 0008 | L |
| 0010 | Coque, accueil des espaces (10.0) | app : accueil, création, adhésion | 0005 | M |
| 0011 | Catalogue (10.1) | app : catalogue réel | 0010 | S |
| 0012 | Fiche KPI (10.2) | app : fiche, versions, diff | 0011, 0003, 0004, 0009 | M |
| 0013 | Éditeur de graphe (10.3) | app : édition et soumission | 0012, 0002, 0006, 0007 | L |
| 0014 | Propositions (10.4) | app : revue, approbation, fusion | 0006, 0012 | L |
| 0015 | Comparaison (10.5) | app : lancement, matrice, détail | 0009, 0010 | M |
| 0016 | Connexions (10.6) | app : connexions personnelles | 0008, 0010 | S |
| 0017 | Administration (10.7) | app : gouvernance par proposition | 0006, 0010 | M |
| 0018 | Connecteur Snowflake | comparaison Databricks × Snowflake | 0008, 0009 | M |
| 0019 | Packaging sidecar et build release | installateurs signés, tests de fumée | 0008, 0018 | M |
| 0020 | Tags des versions fusionnées hors d'Atlas | `sync` qui tague les fusions faites sur GitHub | 0005, 0006 | S |
| 0021 | Écarts de compilation entre moteurs | même résultat sur les trois dialectes : division, semaine, garde | 0007, 0018 | S |
| 0022 | Comparer une déclinaison from scratch | Nordis ES comparée à côté de FR et DE | 0009, 0015, 0018 | S |
| 0023 | Administration : retraits et rôles multiples | app : retirer un membre ou un domaine, plusieurs rôles par membre | 0017 | S |
| 0024 | Graphes volumineux dans l'éditeur | rendu fluide au-delà de 50 nœuds | 0013 | S |
| 0025 | Jeton GitHub au coffre | device flow, jeton rangé par espace, dépôts privés | 0006, 0008, 0016 | M |
| 0026 | Parcours WebKit de bout en bout | parcours 0010–0016, graphe de 200 nœuds et axe sous WebKit | 0010–0016, 0024 | S |
| 0027 | Scénarios de test front | un scénario et un test front par vérification, catalogue `docs/tests/scenarios.md` | 0010–0026 | M |
| 0028 | Base partagée entre processus | la CLI et l'app ouvrent la même base : attente, puis « Base de l'espace occupée » | 0005, 0009 | S |
| 0029 | Sources communes d'une comparaison | sources du canonique gardées telles quelles : annoncées avant lancement, listées dans le résultat | 0009, 0015, 0022 | S |
| 0030 | Horodatages indépendants de la session | casts sans fuseau ; colonnes Databricks lues en heure murale de leur fuseau déclaré | 0007, 0010, 0021 | S |
| 0031 | Horodatages avec fuseau des sources Snowflake | colonnes `TIMESTAMP_LTZ` et `TIMESTAMP_TZ` lues en heure murale de leur fuseau déclaré | 0018, 0030 | S |
| 0032 | Création de déclinaisons depuis la fiche | brouillon v1 en surcharge ou from scratch, puis éditeur | 0012, 0013, 0006 | S |
| 0033 | Rattacher un espace neuf à un dépôt vide | Administration et création : adresse d'un dépôt vide, connexion GitHub, push de l'espace, créateur toujours référent | 0005, 0008, 0017, 0025, 0032 | M |
| 0034 | Réinitialiser le rattachement | remise à zéro locale d'un rattachement interrompu (`origin`, références, commit d'identité), le dépôt distant intact | 0005, 0017, 0033 | S |
| 0035 | Parcours de bout en bout | dix histoires Playwright à plusieurs comptes et plusieurs écrans (équipe, relecture, évolution, déclinaison, comparaison, session expirée, fusion refusée, hors ligne, deux espaces, suivi après fusion), contrôlées à l'écran et dans le dépôt | 0005–0034 | M |
| 0036 | Points d'accès REST | `atlas compare`, `atlas rest-key` et `atlas rest-usage` : sources `duckdb` servies par un point `rest`, clé au coffre ou en environnement, budgets et cache Parquet (`--refresh`), ADR 0050–0054 | 0007, 0008, 0009, 0018 | L |
| 0037 | Connecteur BigQuery | dialecte `bigquery` de la compilation, connecteur REST `jobs.query`, OAuth Google, écrans, recette réelle hors CI ; livré point par point, ADR 0076 | 0007, 0008, 0009, 0016, 0018 | L |
| 0038 | Initialiser un dépôt existant comme espace | `atlas init` écrit `atlas.yaml` et `governance.yaml` dans un dépôt qui a déjà du contenu ; puis la même initialisation depuis « Rejoindre un espace », par une pull request | 0005, 0006, 0025, 0033 | M |
| 0039 | Retirer un espace de ce poste | aperçu des pertes (commits non poussés, brouillons, espace jamais rattaché), retrait local par l'API, menu de la carte et confirmation, nettoyage du coffre et des index, révocation au mieux ; ADR 0087 | 0005, 0008, 0025, 0034 | M |
| 0040 | Justification de soumission pré-remplie | à la soumission d'une déclinaison, le champ Justification reprend la justification de la déclinaison et une ligne par surcharge, modifiable ; texte retouché repris ; ADR 0088 | 0006, 0013 | S |
| 0041 | Ajouter une entité depuis l'Administration | section « Entités », ajout par la proposition de gouvernance (atlas.yaml dans le même commit), validation serveur, justification rédigée ; ADR 0089 | 0006, 0017, 0023 | S-M |
| 0042 | Un point d'accès « Groupe » pour toutes les entités | la comparaison retient, à défaut d'un point propre à l'entité, l'unique point sans entité de la plateforme ; une connexion pour toutes les entités ; ADR 0090 | 0008, 0009, 0015 | S |
| 0043 | Modifier ou retirer un point d'accès | actions « Modifier » et « Retirer » sur l'écran Connexions, par proposition sur access_points.yaml ; plateforme et identifiant figés ; tokens orphelins effacés ; ADR 0091 | 0008, 0020, 0042 | S-M |
| 0044 | Entités : nom lisible et périmètre | forme objet {id, label, perimeter} dans atlas.yaml, périmètre d'entité ajouté au scope des deux côtés de la comparaison, saisie dans l'Administration ; puis nom affiché partout ; ADR 0092 | 0012, 0041, 0042 | M + S |
| 0045 | Retirer une entité inutilisée | refus tant qu'une déclinaison, un membre, un point d'accès ou une proposition ouverte la référence (liste affichée) ; retrait par la proposition de gouvernance ; ADR 0093 | 0041, 0043, 0044 | S-M |
| 0046 | Connecteur Microsoft Fabric | dialecte fabric (semaine ISO, moyenne convertie, refus), connecteur TDS python-tds corrigé (redirection, TLS), OAuth Entra par client, écrans, recette sur Lakehouse ; ADR 0094, mode opératoire | 0007, 0008, 0009, 0037 | L |
| 0047 | Liaison Skifer, lot 0 (Plan 51.0 – 51.2 du moteur) | moteur `v4.2.0` et imports du moteur testés ; refus du découpage qu'un calendrier fiscal ne définit pas (décision produit attendue) ; garde SQL prouvé par emplacement | 0002, 0007 | S (point 2 : M en option A) |
| 0048 | Mesurer la dépendance à une ligne de rang k (Plan 51.11 du moteur) | `scripts/mesure_rang_k.py` autonome : trois mécanismes, tableau agrégé sans nom de page, hors réseau | — | S |
| 0049 | `atlas export` (Plan 51.6 du moteur) | un KPI exporté au contrat `atlas-export/v1` (vue, modèle, pont, calendrier, manifeste), déterministe, validé par `skifer atlas check-export` ; décisions E1 – E7 attendues | 0007, 0044, 0047 | L |
| 0050 | Contrôle de la table servie (Plan 51.17 du moteur) | `atlas certificate check` : certificat, définition couverte, lecture complète/partielle ou indisponible (droits), avec les droits de l'utilisateur | 0049 | M |
| 0055 | Carte des KPI (proposé) | grille KPI × entité qui réunit Catalogue et Comparaison, écart expliqué sur place, fiche en une page, relecture à la suite ; éditeur inchangé ; ADR 0101 | 0011, 0012, 0014, 0015 | L |

**Chemin critique** : 0001 → 0002 → 0003 → 0005 → 0006 → 0010 → 0011 → 0012 → 0013 → 0014. La branche « chiffrée » 0007 → 0008 → 0009 → 0018 peut avancer en parallèle dès 0002, et l'extraction 0004 dès 0003.

**Écarts par rapport à l'ordre suggéré par le KICKOFF** : l'extraction (0004) passe avant les espaces Git, parce qu'elle ne dépend que du cœur et donne tout de suite une démonstration `extract` + `diff` sur du SQL réel ; la compilation (0007) passe avant le coffre et le connecteur, parce qu'elle se teste entièrement sur DuckDB ; le test de fumée du binaire figé arrive dès 0008, sans attendre le plan de packaging.

## Reste à faire

Mise à jour le 11 décembre 2026, après les plans 0027 à 0046 et la version 0.2.11. La mise à jour précédente datait du 31 octobre 2026. Cette liste regroupe les « Reste à faire » des plans, sans ce que les plans suivants ont livré. Une ligne se retire quand elle est faite, avec le plan, l'ADR ou la PR qui la règle (voir « Réglé » en fin de liste).

La recette ne se fait plus à la main. Les parcours Playwright, sous Chromium et WebKit, et les parcours de bout en bout du plan 0035 en tiennent lieu. Ce qui demande un compte ou une plateforme réels passe par une sonde automatisée hors CI : un test pytest marqué (`github`, `databricks`, `fabric`, `snowflake`, `rest`, `sidecar`) ou un parcours Playwright sauté sans ses variables. Le suivi de ces sondes est l'issue #112.

**Livré depuis le 31 octobre 2026** :
- Plans 0027 à 0035 : scénarios de test front, base partagée (#64), sources communes (#67), fuseau de session (#71), horodatages Snowflake (#81), déclinaisons depuis la fiche (#131), rattachement à un dépôt vide (#139), réinitialisation du rattachement (#145), parcours de bout en bout (#178).
- Plan 0036, points d'accès REST (#208), dans la version 0.1.0.
- Plan 0037, BigQuery, points 1 à 3 : dialecte, connecteur REST, OAuth Google et écrans (#229, #230, #234 ; ADR 0076, 0077, 0079), dans la version 0.2.0. Le point 4, la recette réelle, attend une ressource.
- Plan 0038, initialiser un dépôt existant (#243, #244), dans la version 0.2.3.
- Plans 0039 à 0041 : retirer un espace, justification pré-remplie, ajouter une entité (#252, #253, #254), dans la version 0.2.5.
- Plans 0042 à 0044 : point d'accès « Groupe », modifier ou retirer un point d'accès, nom et périmètre des entités (#260, #262, #264, #265), dans la version 0.2.6.
- Plan 0045, retirer une entité inutilisée (#267), dans la version 0.2.7.
- Plan 0046, Microsoft Fabric, points 1 à 3 et autotest TLS du binaire figé (#273 à #276 ; ADR 0094), dans la version 0.2.9. Le point 4, la recette réelle, n'est pas consigné en entier.
- Corrections de la recette du 10 décembre : relocalisation d'une source (#287, ADR 0097), refus « aucun point d'accès » (#286), refus rédigés par Atlas lisibles dans l'historique (#285, ADR 0096), aide pour autoriser une autre plateforme (#280). Version 0.2.11.
- Livraison : installateurs non signés publiés par le tag, MSI compris (#239, ADR 0081) ; coffre Windows en entrées découpées (#236, ADR 0080) ; magasin de certificats du système (#247, ADR 0085) ; certificat macOS auto-signé stable (#278, ADR 0095).

**Attend une ressource** :
- Certificats Apple Developer ID et Windows, à poser en secrets du dépôt. Vérifier ensuite la signature, la notarisation, Gatekeeper et SmartScreen au premier tag (0019, critère 1). D'ici là, les installateurs portent `_non-signe` (ADR 0081) ; sous macOS, un certificat auto-signé stable garde les autorisations du trousseau (ADR 0095).
- BigQuery (0037, point 4) : un projet GCP de test (le bac à sable suffit) et un client OAuth Google. La sonde `test_bigquery_real.py` et l'ADR 0078 sont dans la PR brouillon #231, pas sur `main`. Restent ensuite :
  - le même résultat que DuckDB sur ce projet (critère 6) ;
  - la connexion et le test d'un point d'accès contre l'API officielle, que les parcours S-0037 ne rejouent pas.
- Compte Snowflake, pour :
  - le test réel, avec la clé privée et le SSO du fournisseur d'identité d'un client pilote (0018, critère 1) ;
  - les trois `TIMESTAMP_*` et une colonne texte, puis l'élagage des micro-partitions sous `CASE`/`TYPEOF` sur une grande table (0031, #82) ;
  - le mécanisme d'échec Snowflake et les règles de l'ADR 0025 (0007, 0021) ;
  - une comparaison réelle de Nordis ES, avec la table commune des jours comptables sur ce compte (0022) ;
  - les ajustements de compilation qu'ils révéleraient.
- Machine Windows x64 : la mesure de `useStable` de l'ADR 0028, à 200 et 2 000 nœuds, faite jusqu'ici sur un Apple M5 (0024, #96).
- Fournisseur REST réel avec une clé de test (0036, marqueur `rest`) : registre d'usage comparé au compteur du fournisseur, clé passée en variable d'environnement sur un serveur sans session graphique.

**Reste à faire, sondes à écrire ou à repasser** :
- Fabric (0046, point 4) :
  - un passage complet de `test_fabric_real.py`. Le dernier passage consigné, le 9 décembre 2026, donne 19 tests sur 20, avant le correctif de la base absente (#274) ;
  - une comparaison Revenu net sur le Lakehouse de test, réconciliée avec DuckDB (critères 5 et 6). La recette du 10 décembre a lancé des comparaisons Fabric depuis l'app (#282 à #284) ; aucun résultat réconcilié n'est consigné ;
  - la connexion du binaire figé à Fabric (critère 7). `_selftest` ne vérifie que la couche TLS, sans réseau (#276) ;
  - la PR en amont vers `python-tds` pour la redirection TDS, à montrer au propriétaire avant publication (ADR 0094).
- Databricks :
  - l'OAuth réel par le navigateur du système. La sonde et le parcours de l'ADR 0075 passent par un jeton saisi ;
  - la règle de la semaine de l'ADR 0025 : la sonde de l'ADR 0072 couvre la division et la garde, pas la semaine (0007, 0021).
- Dépôt GitHub de test, pour ce que la sonde `test_recette_github.py` (#206) ne couvre pas :
  - l'enregistrement de la gouvernance avec la règle Code Owners (0017) ;
  - le rattachement dans une organisation, avec SSO et règles de branche, et le message quand une règle de branche refuse le push (0033) ;
  - la réinitialisation après une publication partielle : vider ou supprimer le dépôt, puis rattacher de nouveau (0034, critère 9) ;
  - le parcours d'une équipe à deux comptes GitHub : proposition, revues, fusion (S-0035-11).
- App installée, ce que les parcours Playwright n'exercent pas :
  - installation sur un poste vierge de chaque OS (0019). La recette de la 0.2.4 (#250) a installé le DMG sous macOS et passé le parcours complet ; un poste vierge n'est pas consigné ;
  - sous Windows : trousseau réel, connecteurs figés et parcours complet dans l'app installée (0008, 0018, ADR 0080) ;
  - fenêtre native, navigateur système ouvert par le plugin shell (0015, 0016), et un graphe réel d'une centaine de nœuds (0024).
- Limites consignées, sans correction prévue :
  - course entre `ls-remote` et `push` au rattachement (0033, ADR 0037) ;
  - un `origin` venu d'un `include.path` ou de `.git/remotes` n'est pas réinitialisable depuis Atlas (0034).

**Usages et relectures produit** (propriétaire) :
- Fiche KPI, dont la maquette « Définition » est à retravailler (0012).
- Session d'édition avec un utilisateur métier (0013), qui dira aussi si le seuil de 50 nœuds (rendu des seules cartes visibles) gêne (0024).
- Libellés de l'administration, avec un référent (0017, 0023).
- Attributs ajoutés au concept Commande de la démonstration sans changer sa version, pour la comparaison de Nordis ES (0022).
- Extraction d'un vrai script de production, sans rien déposer dans ce dépôt public (0004).
- Relecture d'un diff from scratch (0014).

**À décider** :
- Moyenne de « dernières valeurs » et modèles sémantiques Skifer (#270). Les questions touchent surtout le moteur `skifer`.
- Renommer l'identifiant d'une entité : reporté par le propriétaire le 8 décembre 2026 (`docs/features-a-shaper.md`, feature 2).

**Hors périmètre, à décider** :
- Linux : binaire, Secret Service, installateur (0008, 0018, 0019).
- Mise à jour automatique et canal de distribution (0019).
- Notifications (0014).
- Export et comparaisons planifiées (0015).
- Correspondance de valeurs entre vocabulaires locaux et du groupe : aujourd'hui, la source porte la colonne du groupe (0022).
- Rafraîchissement des jetons GitHub à durée limitée (0025).

**Réglé**, les plus récents d'abord :
- Recette de la 0.2.4 installée depuis le DMG sous macOS, concluante : création de concepts et de KPI, connexion Databricks, rattachement GitHub, déclinaisons, comparaison chiffrée (4 décembre 2026, #250).
- Connexion GitHub par le device flow dans l'app installée (0025) : passée sous Windows (ADR 0085), puis sous macOS une fois le magasin de certificats du système utilisé (#247, version 0.2.4), par le rattachement GitHub de la recette #250.
- Trousseau Windows qui refusait les jetons OAuth réels : entrées découpées (ADR 0080, #236).
- Installateurs publiés par le tag, signés ou non, avec le client OAuth GitHub (ADR 0081, #239).
- Comparaison Databricks réelle depuis l'écran (0015, 0016) : parcours `app/e2e/comparaison-databricks-reelle.spec.ts`, hors CI, 1 passé sur 1 le 28 novembre 2026 sur Databricks Free Edition (ADR 0075, #228).
- Requête agrégée réelle (0008) et SQL Databricks du plan 0007 sur un warehouse réel, comparés à DuckDB : sonde `core/tests/test_databricks_real.py`, hors CI, 27 tests sur 27 le 26 novembre 2026 (ADR 0072, #225). Jeton refusé en 403 : ADR 0073, #224.
- Tags au `sync` après des fusions faites sur GitHub en `merge`, `squash` et `rebase`, rattachement d'un dépôt privé vide puis adhésion (0020, 0025, 0033) : sonde `core/tests/repo/test_recette_github.py`, hors CI, le 15 novembre 2026 (#206).
- Espace sans dépôt distant, qui ne pouvait recevoir aucun domaine (#160) : ADR 0065, #207.
- Coque et accueil sous Tauri : `scripts/smoke-app.sh` dans `release.yml` lance l'app construite sur macOS arm64 et x64, et vérifie le serveur, son token et la fermeture (ADR 0060). Sous Windows, la CI de release teste le binaire figé du serveur (`test_sidecar.py`), pas l'app.
- Révision et retrait d'une proposition depuis l'écran : « Modifier ma proposition », « Envoyer la révision », « Retirer la proposition » (0006).
- Client OAuth « Skifer Atlas » sur GitHub, device flow activé, sans expiration des jetons : créé le 2 décembre 2026, son identifiant public est la variable du dépôt `ATLAS_GITHUB_CLIENT_ID`, fixée à la compilation des installateurs à partir de la 0.2.2 (0025, ADR 0081).
- Seuils de comparaison 99 / 90 : validés par le propriétaire le 29 novembre 2026 (0015).
- Rattachement interrompu (`origin` d'une autre adresse, publication partielle, commit d'identité déjà fusionné) impossible à corriger depuis Atlas : action « Réinitialiser le rattachement », locale, sans toucher au dépôt distant : plan 0034, ADR 0038.
- Espace neuf sans dépôt distant, bloqué à « Pas encore de dépôt distant » : rattachement à un dépôt vide depuis l'Administration et le panneau de création, connexion GitHub comprise, créateur toujours référent (issue #137) : plan 0033, ADR 0037.
- Onglets de la fiche sous WebKit macOS : boutons avec tabulation explicite, accessibles avec Tab seul (ADR 0030, complément du 4 novembre 2026).
- Colonnes `TIMESTAMP_LTZ` ou `TIMESTAMP_TZ` d'une source Snowflake : plan 0031, ADR 0036.
- Test de fumée de l'app trop juste sur le runner macOS Intel de la CI (6 à 15 s pour 10 s) : limite de 20 s sur ce runner seulement, ADR 0023 (#72).
- Deux `git fetch` concurrents sur un même clone (synchronisation pendant le chargement de l'écran Propositions), vus dans l'e2e S-0006-12 : ADR 0035.
- Paramètres de session : fuseau de session de Databricks et `TIMESTAMP_TYPE_MAPPING` de Snowflake : plan 0030, ADR 0034.
- Sources communes d'une comparaison, annoncées avant lancement et listées dans le résultat : plan 0029, ADR 0033.
- Base d'un espace ouverte en même temps par la CLI et l'app : attente, puis « Base de l'espace occupée » (issue #61) : plan 0028, ADR 0032 ; suivi de la relecture (#65) inclus.
- Ports e2e occupés : la configuration Playwright les vérifie avant de lancer quoi que ce soit, et nomme chaque port pris avec son processus (`app/e2e/ports.ts`, issue #61).
- Parcours des plans 0010 à 0016 et graphe de 200 nœuds sous WebKit, le moteur de Tauri macOS, avec les contrôles d'accessibilité axe : plan 0026, ADR 0030.
- Test instable de `test_snowflake_compare.py` : une vraie course dans `get_comparison`, qui pouvait lire « interrupted » une comparaison en train de se terminer. Corrigée, avec un test dédié.
- Même course au démarrage : une lecture entre la création de la ligne et l'inscription du job lisait « interrupted ». La ligne et le job sont créés sous le même verrou, et `get_comparison` relit le registre (issue #59).
- Tag posé au `sync` après une fusion faite sur GitHub : plan 0020, ADR 0024.
- Écarts de compilation (division, `WEEK_START`, garde sur une sortie vide) : plan 0021, ADR 0025.
- Nordis ES comparée en from scratch : plan 0022, ADR 0026.
- Administration, retraits et rôles multiples : plan 0023, ADR 0027.
- Rendu de React Flow au-delà de 50 nœuds : plan 0024, ADR 0028.
- Jeton GitHub au coffre : plan 0025, ADR 0029.
