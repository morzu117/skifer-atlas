# Plan 0053 — Exporter le graphe Atlas en pipeline Skifer strict

## Objectif

Un KPI dans le gabarit de 51.11 se publie depuis un pipeline déclaratif qui conserve le grain, les valeurs et les dépendances du graphe Atlas.

## Périmètre

La commande locale `atlas export` couvre les canoniques et les déclinaisons résolues. Le certificat, la comparaison continue des compilateurs (51.14), l'interface et les changements du moteur relèvent d'autres points.

## Références

Plan moteur 51 §4–6 et §10, décisions D1, D2, D4 B, D5, D7 et D8, ADR Atlas 0045 et 0098, plans Atlas 0049, 0051 et 0052. Les recettes moteur `tests/test_atlas_four_kpis.py` et `tests/test_calendar_period.py` exercent le format de `docs/yaml_spec.md`. Le vérificateur de `atlas-export/v1` applique notamment R14 et R16.

## Constat rejoué

À 4bcebe7, la mesure 0052 classe les quatre fichiers de `examples/espace-nordis/kpis` dans le gabarit. Dans une copie Git propre de l'espace, `atlas export revenu-net --target databricks --out ../export` réussit. Le manifeste indique `build.path: view` et `build.input_dialect: databricks`.

## Spécification

La sélection automatique évalue les ancêtres de la sortie du graphe résolu pour la cible demandée. Un graphe admissible suit le chemin pipeline. Hors gabarit, la commande explique la cause de 0052 et utilise le chemin vue sous les contrôles de 0049 et 0051. L'option `--construction pipeline` refuse ce graphe en citant la cause. L'option `--construction view` reproduit le comportement historique, y compris le refus des rangs. Un échec de validation du pipeline interrompt l'export.

| Nœud Atlas | Construction livrée |
|---|---|
| Source | Entrée de `tables` sur la relation physique, avec projections typées pour les dates. |
| Filtre | Condition du catalogue fermé au stade de son entrée, en conservant le traitement déclaré des valeurs nulles. |
| Compute | Opération de colonne fermée, dont `calc` pour l'arithmétique. |
| Temporal period | `calendar_period` avec colonne, clé de calendrier, grain et cible. Le fichier du calendrier fiscal accompagne le pipeline. Pour `civil`, A′ calcule le premier jour du grain sans fichier ni version. |
| Join | Côtés et sens du graphe, paires de `keys` dans l'ordre, traduction de la cardinalité et de `check`. Conserver les agrégations de branche avant la jointure, comme les préparations coûts et commandes de la recette moteur. |
| Union | Aligner les colonnes déclarées par branche et respecter le mode all ou distinct. |
| Kpi_ref | Lire la relation publiée du KPI dans le schéma choisi. La source déclare `depends_on` avec son produit et sa version X.0.0. La provenance garde la définition versionnée. |
| Aggregate | Reprendre `group_by`, les triplets de mesures et les conditions de having. |
| Deduplicate ou rang sélectionné | `keep_rank` reprend partition, ordre déterministe et rang positif. Vérifier la concordance avec une éventuelle règle de dernière valeur (R14). |
| Metric_op aggregate_first | Livrer les composantes au grain commun. Le modèle déclare la métrique `type: derived` et le manifeste reprend son expression fermée (R16). L'additivité appartient aux composantes. |

Le manifeste représente la construction par le champ v1 `build.path: pipeline`. Il référence le pipeline, le modèle, les définitions et les calendriers livrés et inventorie leurs SHA-256. Aucune entrée ni artefact de vue. Les capacités proviennent du moteur. L'export vérifie le contrat avant la remise atomique du dossier.

Le périmètre de déclinaison se résout par les rattachements de 0051 et devient un `filter` sur les sources concernées avant agrégation ou classement. Les entités de complétude restent les valeurs physiques sélectionnées dans leur ordre déclaré. Aucun `row_policy`. Refuser un rattachement ambigu, une plateforme incompatible, un calendrier incohérent, une référence introuvable, un ordre non déterministe ou une traduction qui changerait la sémantique du graphe. Les conditions E1 et E5 de 0049 restent obligatoires à l'export.

## Critères d'acceptation

1. Les quatre canoniques Nordis passent la vérification du manifeste et du schéma sémantique sur leurs cibles respectives.
2. Sur les mêmes lignes DuckDB, le revenu net lu via le modèle du pipeline publié égale celui de la vue, cellule par cellule.
3. Marge brute et Panier moyen citent la relation publiée de Revenu net et sa dépendance en 4.0.0.
4. En vue forcée, les octets de la référence contrat-moteur.expected restent ceux de 0049 après normalisation historique du SHA de l'espace.
5. Le chemin pipeline se charge en mode strict. Aucun SQL d'auteur exécutable ni row_policy dans les artefacts. Un refus laisse le dossier de destination absent.

## Tests

Recettes CLI des quatre dossiers, publication et requête DuckDB, comparaison des fichiers de référence, contrôle du placement des filtres et mutations de refus. Gate Python du dépôt et lint des scripts.

## Dépendances

Plans Atlas 0049, 0051 et 0052, moteur 51.12 et 51.13 A. La recette civile dépend de 51.13 A′.

## Estimation

L. Les agrégations de branche et l'ordre des opérations doivent être conservés lors du passage du graphe Atlas aux étapes du pipeline.

## Mise en œuvre

Le sélecteur appelle la mesure de 0052 sur le graphe résolu. Le wheel embarque le même fichier que le script autonome. Un refus de chargement, de compilation stricte ou de vérification du contrat interrompt la remise du dossier. La commande de contrôle des anciens certificats continue à demander explicitement une vue, comme dans 0050.

L’[ADR 0099](../decisions/0099-preparations-du-pipeline-exporte.md) fixe le rôle des préparations. Les KPI référencés fournissent leurs colonnes physiques au moyen de `tables[].depends_on`. Le modèle calcule les expressions dérivées sur les composantes. Pour Marge brute et Panier moyen, l’agrégation des coûts ou des commandes précède la jointure avec `<schéma>.atlas_revenu_net`. Comme dans la recette du moteur, le projet consommateur publie d’abord la préparation. Son fichier porte le nom de sa relation dans le schéma choisi, par exemple `prep_atlas_marge_brute__n04.yaml`. Pour plusieurs préparations, les relations d’entrée dans `tables` donnent l’ordre de publication. Le manifeste inventorie chaque fichier avec son rôle et son empreinte. Atlas valide leur compilation pour la cible.

Le périmètre d’une déclinaison devient un filtre de table sur chaque rattachement physique. La sélection des entités d’un canonique s’applique à l’entrée de l’agrégation finale, ou après la sélection de rang lorsque déplacer le filtre changerait le classement. Le champ `scope.application` garde la valeur `view_before_aggregation` imposée par le schéma v1. Le rang sélectionné utilise la dernière paire du tri déclaré comme départage. Le dédoublonnage conserve aussi le placement Atlas des valeurs nulles et le départage sur les colonnes restantes. L’union utilise une jointure externe complète sur deux marqueurs constants distincts puis une projection des colonnes alignées. Le mode distinct regroupe ensuite toutes les colonnes alignées. La recette DuckDB obtient 14 en mode all et 7 en mode distinct à partir de deux observations identiques de montant 7.

### Déclarations illustratives Nordis

Décision du propriétaire du 21 décembre 2026. Marge brute, Panier moyen et Taux de service déclarent chacun `entity_column: entite`, une ligne par entité et par mois, un seuil de 1 et un délai P3D. Le mois est fiscal pour les deux premiers et civil pour le dernier. Chaque métrique déclare explicitement `multi_entity: union_rows`.

| KPI | Composantes, unité et additivité | Formule et unité |
|---|---|---|
| Marge brute | revenu_net et cout_ventes, sommes monétaires en EUR, additives | marge_brute, EUR |
| Panier moyen | revenu_net, somme additive en EUR, et nb_commandes, compte distinct non additif | panier_moyen, EUR |
| Taux de service | lignes_ok et lignes, comptes de lignes additifs | taux_de_service, ratio |

Dans les définitions Atlas, les trois résultats dérivés portent la déclaration prudente `non_additive`. Le manifeste v1 exige `expr` pour ces métriques et réserve `additivity` aux composantes selon R16. Le modèle livre la formule inchangée et son type `derived`. La recette ne complète aucune définition à l’exécution.

### Recettes sur le moteur épinglé

Atlas épingle Skifer à `c363005337ee6b74a9e68e3e9402576240939921` et le connecteur DuckDB de développement à `c86de9ef`. Les quatre exports passent `skifer atlas check-export` et `skifer semantic validate --schema` sur leur cible déclarée. Taux de service utilise le calendrier civil sans fichier ni version. En vue forcée, la référence `contrat-moteur.expected` conserve ses octets après la normalisation historique du seul SHA de l’espace.

Sur DuckDB, `publish_certified` promeut le pipeline Revenu net à l’état `PROMOTED`. Le moteur reconnaît la projection de la date comptable vérifiée DATE comme `cast:date_identity`. La requête du modèle avec le registre de certification et la lecture de la vue forcée donnent les mêmes cellules.

| Mois fiscal | Entité | Modèle après publication certifiée | Vue forcée |
|---|---|---:|---:|
| 2026-01-01 | ES | 70 | 70 |
| 2026-01-01 | FR | 140 | 140 |
| 2026-02-01 | FR | 35 | 35 |

La facture du 31 janvier est rattachée au 1er février par sa date comptable. Le filtre de statut et le périmètre excluent respectivement une facture annulée et une entité étrangère.

La spec PyInstaller inclut explicitement `mesure_gabarit` dans les `hiddenimports`. L’autotest du sidecar importe ce module au démarrage de son diagnostic, ce qui vérifie sa disponibilité dans le binaire distribué. Le test de fumée du binaire macOS arm64 construit depuis cette spec passe, y compris l’appel à `/api/_selftest`.
