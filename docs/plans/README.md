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

**Chemin critique** : 0001 → 0002 → 0003 → 0005 → 0006 → 0010 → 0011 → 0012 → 0013 → 0014. La branche « chiffrée » 0007 → 0008 → 0009 → 0018 peut avancer en parallèle dès 0002, et l'extraction 0004 dès 0003.

**Écarts par rapport à l'ordre suggéré par le KICKOFF** : l'extraction (0004) passe avant les espaces Git, parce qu'elle ne dépend que du cœur et donne tout de suite une démonstration `extract` + `diff` sur du SQL réel ; la compilation (0007) passe avant le coffre et le connecteur, parce qu'elle se teste entièrement sur DuckDB ; le test de fumée du binaire figé arrive dès 0008, sans attendre le plan de packaging.

## Reste à faire

Mise à jour le 31 octobre 2026, après les plans 0019 à 0026. Cette liste regroupe les « Reste à faire » des sections « Mise en œuvre » des plans, sans ce que les plans suivants ont livré. Une ligne se retire quand elle est faite, avec le plan ou l'ADR qui la règle (voir « Réglé » en fin de liste).

**Comptes et certificats** (bloquent une vérification réelle) :
- Certificats Apple Developer ID et Windows à obtenir, puis à poser en secrets du dépôt. Vérifier ensuite la signature, la notarisation, Gatekeeper et SmartScreen au premier tag (0019, critère 1).
- Espace Databricks de test, pour :
  - l'OAuth réel et la requête agrégée (0008) ;
  - une comparaison réelle, depuis l'API puis depuis l'écran (0009, 0015, 0016) ;
  - l'exécution à la main du SQL Databricks généré, avec les règles de l'ADR 0025 : division, semaine, garde (0007, 0021).
- Compte Snowflake, pour :
  - le test réel, avec le SSO du fournisseur d'identité d'un client pilote (0018, critère 1) ;
  - le mécanisme d'échec Snowflake et les règles de l'ADR 0025 (0007, 0021) ;
  - une comparaison réelle de Nordis ES, avec la table commune des jours comptables sur ce compte (0022) ;
  - les ajustements de compilation qu'ils révéleraient.
- Dépôt GitHub de test, pour :
  - l'enregistrement réel de la gouvernance avec la règle Code Owners (0017) ;
  - le tag posé au `sync` après une fusion faite dans l'interface de GitHub (0020) ;
  - la connexion par le device flow et l'adhésion à un dépôt privé (0025).
  - le rattachement réel d'un espace local à un dépôt vide, créé sans README : push, droits (`permissions`) et règles de branche de l'organisation, SSO compris (0033) ;
  - la réinitialisation après une publication partielle : vider ou supprimer le dépôt sur l'hébergeur, puis rattacher de nouveau (0034).

**Vérifications à la main** :
- Installation sur un poste vierge de chaque OS, puis le parcours accueil → catalogue → fiche (0019).
- Dans l'app Tauri installée, ce que les parcours WebKit du plan 0026 n'exercent pas : fenêtre native, ouverture du navigateur système par le plugin shell (0015, 0016), démarrage et arrêt du sidecar empaqueté, trousseau système. Un graphe réel d'une centaine de nœuds (0024).
- Keyring et connecteurs figés sous Windows (0008, 0018). La CI couvre `_selftest` et les tests du binaire ; un poste réel reste à faire.
- Extraction d'un vrai script de production anonymisé (0004).
- Relecture d'un diff from scratch (0014).

**Relectures produit** :
- Fiche KPI, dont la maquette est à retravailler (0012).
- Session d'édition avec un utilisateur métier (0013), qui dira aussi si le seuil de 50 nœuds (rendu des seules cartes visibles) gêne (0024).
- Libellés de l'administration, avec un référent (0017, 0023).
- Attributs ajoutés au concept Commande de la démonstration sans changer sa version, pour la comparaison de Nordis ES (0022).

**Hors périmètre, à décider** :
- Linux : binaire, Secret Service, installateur (0008, 0018, 0019).
- Mise à jour automatique et canal de distribution (0019).
- Notifications (0014).
- Export et comparaisons planifiées (0015).
- Correspondance de valeurs entre vocabulaires locaux et du groupe : aujourd'hui, la source porte la colonne du groupe (0022).
- Rafraîchissement des jetons GitHub à durée limitée (0025).

**Réglé** depuis la mise à jour précédente :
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
