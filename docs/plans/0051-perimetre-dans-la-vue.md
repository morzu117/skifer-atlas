# Plan 0051 — Périmètre de la déclinaison dans la vue exportée

## Objectif

Exporter la définition d'une déclinaison sur les lignes de son entité et retrouver ses cellules de comparaison au grain publié.

## Périmètre

La CLI locale livre une vue par déclinaison. La consolidation entre fournisseurs, les droits de lecture, la publication, le contrôle d'un certificat et l'interface restent du ressort de leurs plans respectifs.

## Références

Plan moteur 51 §4–6, §9 point 51.10 et §13, contrat atlas-export/v1 (R2, R7, R11, R15), plans Atlas 0044, 0049 et 0050, ADR 0086, 0092 et 0098. Voir export.py, model/resolve.py, compile/scope.py et compare/orchestrate.py.

## Constat rejoué

Dans une copie Git propre de l'espace Nordis, les deux sources Databricks du canonique ont été déclarées DuckDB pour exécuter la vue sur les CSV synthétiques de tests/fixtures/compare/revenu-net/nordis-de. La commande suivante cherche une définition absente sous kpis/.

```sh
atlas export revenu-net--nordis-de --target duckdb --out ../absent
```

Avec `atlas export revenu-net --entities nordis-de`, le prédicat sur DE et AT précède l'agrégat de sortie. La vue canonique donne 32 715 480 pour DE et 10 285 000 pour AT. Sur les mêmes fichiers, `atlas compare . revenu-net --variants nordis-de --by mois_fiscal,entite --duckdb-data <données> --format json` applique le périmètre sur les sources rattachées. La somme des cellules canoniques vaut 43 000 480 et celle des cellules de la déclinaison 43 415 990.

## Spécification

- Depuis l'espace propre, `atlas export <kpi> --variant <entité> --target <dialecte> --out <dossier>` lit variants/<kpi>/<entité>.yaml. Si --entities est précisé, la sélection doit se limiter à cette entité. Sans --variant, la commande conserve le contrat 0049.
- L'identité <kpi>--<entité>, la version du canonique et l'appartenance à l'espace sont contrôlées. La résolution Atlas applique les surcharges de nœuds et de sémantique ou prend le graphe from_scratch avec ses rattachements physiques. La cible est celle des sources effectivement compilées.
- La condition unique de l'entité sur l'attribut d'entité du KPI, littéralement equals ou in, entre dans le Scope du compilateur. Les sources rattachées la reçoivent avant les opérations du graphe, y compris les fenêtres et agrégations intermédiaires. Le grain temporel reste celui de la définition. La vue expose la dimension physique du group_by correspondant au rattachement. Une dimension absente ou ambiguë est refusée.
- Chaque vue, modèle et pont porte le nom de la déclinaison (clé SQL avec les tirets remplacés par des soulignements). La définition résolue identifiée par la déclinaison permet au moteur de vérifier le graphe livré. L'export garde également les octets du canonique, de la déclinaison et des KPI référencés avec leur empreinte.
- Le manifeste déclare view_before_aggregation. Les expected_entities du manifeste et du pont sont exactement les valeurs physiques du périmètre de cette seule déclinaison, dans l'ordre de déclaration (DE et AT pour nordis-de, selon 0049). Le calendrier et la devise viennent de la définition résolue. Le périmètre ne produit aucun row_policy.
- Le refus précède la remise du dossier pour une déclinaison inconnue, incohérente ou périmée, une sélection hors périmètre, un périmètre absent, un opérateur non admis ou un rattachement indisponible. Les refus contractuels de 0049 s'appliquent.

## Critères d'acceptation

1. Sur DuckDB, deux vues de déclinaisons coexistent et reproduisent les totaux de leurs cellules Atlas sur les mêmes données, y compris en présence de lignes étrangères.
2. Les modes override et from_scratch couvrent equals et in, la résolution d'une colonne physique et le maintien du grain. Un filtre tardif doit faire échouer le contrôle.
3. Chaque dossier passe skifer atlas check-export. Un parcours de tous ses fichiers vérifie l'absence de row_policy.
4. Les cas de refus ne créent aucun export. La référence contrat-moteur.expected reste identique octet par octet selon la normalisation existante du commit Git.

## Tests

Intégration CLI de comparaison et d'export, exécution des vues DuckDB, inspection du SQL, des définitions et du manifeste, mutations de l'espace pour les refus, test de référence canonique de 0049. Aucun parcours graphique.

## Dépendances

Plans Atlas 0002, 0007, 0044 et 0049. Vérificateur de l'épinglage moteur existant.

## Estimation

M. Les rattachements physiques et la provenance du graphe résolu concentrent le travail.

## Mise en œuvre

L'option `--variant nordis-de` sélectionne la définition `revenu-net--nordis-de`. Le compilateur reçoit le même périmètre de source qu'en comparaison. La résolution du graphe précède le chargement de ses références, ce qui permet aussi à une déclinaison from_scratch d'utiliser ses propres sources. Le modèle et le pont décrivent la version de la déclinaison. Le manifeste relie le modèle à la définition résolue pour R2 et inventorie le YAML original de la déclinaison avec son SHA-256.

Le test `test_variant_views_match_compare` installe deux vues dans la même base DuckDB et compare chaque cellule au résultat JSON de la CLI. Les CSV Nordis sont synthétiques. La copie de recette espagnole utilise la date de facture déclarée en Europe/Paris pour respecter le calendrier fiscal. Le graphe espagnol Nordis d'origine, dont la date locale est en Europe/Madrid, reste soumis au refus de fuseau de 0049. Un agrégat quotidien dans la copie de recette permet de détecter un filtre tardif.

| Déclinaison | Dimension et valeurs | Cellules | Somme dans Atlas et dans la vue |
|---|---|---:|---:|
| nordis-de, override | entite IN (DE, AT) | 16 | 43 415 990 (33 126 150 DE et 10 289 840 AT) |
| nordis-es, from_scratch | sociedad = ES | 8 | 16 335 000 |

En déplaçant expérimentalement le prédicat ES de la source à l'entrée de l'agrégat final, la ligne étrangère ZZ entre dans le total quotidien. DuckDB rend alors 18 335 000 pour ES. Le test détecte cette régression par le montant et par la position du prédicat.

Le vérificateur CLI du moteur accepte chaque dossier de recette. Le test Atlas parcourt leurs fichiers, manifeste compris, pour vérifier l'absence de `row_policy`. Le test de référence compare les six fichiers canoniques et épingle leur empreinte après normalisation du seul commit de l'espace. L'arbre Git de `contrat-moteur.expected` vaut `17da992be65b9b12675f37705b6596fad6ee8a25`.

Sur une copie Git de l'exemple Nordis d'origine, les exports Databricks de nordis-fr et nordis-de passent aussi `skifer atlas check-export`. La tentative Snowflake pour nordis-es signale le fuseau incompatible de n03.fecha_local.
