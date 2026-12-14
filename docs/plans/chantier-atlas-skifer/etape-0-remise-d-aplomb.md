# Étape 0 — Remise d'aplomb

| | |
|---|---|
| **Projets concernés** | Atlas (points A) et Skifer (points S) |
| **Dépend de** | Rien |
| **Taille** | S |
| **Statut** | Proposé le 8 décembre 2026, non shapé |
| **Origine** | Défauts trouvés pendant l'idéation en binôme, vérifiés par lecture |
| **Contre-revue** | Codex (`gpt-6.2-astra`), 8 décembre 2026 : corrections intégrées |

## Objectif

Corriger ce que l'idéation a trouvé de faux ou de périmé dans les deux projets, et mettre Atlas sur une version récente du moteur. Les quatre points sont indépendants : chacun se livre seul.

## Ce qu'il faut faire dans Atlas

### A0.1 — L'inventaire avant retrait d'une entité ignore les accès REST

- **Constat.** `core/src/skifer_atlas/entity_usage.py` compte les déclinaisons, les membres, les propositions ouvertes et les points d'accès. Pour ces derniers, il ne lit que `access_points.yaml`. Or un point d'accès REST porte aussi une entité (`connectors/rest_access_points.py`, champ `entity` de `RestAccessPoint`, fichier `rest_access_points.yaml`). Une entité référencée seulement par un accès REST passe pour inutilisée et peut être retirée. Le défaut est dans la 0.2.7 (plan 0045).
- **À faire.** Lire les deux registres dans `entity_usage`. Ajouter le cas au test du retrait : une entité qui n'a qu'un accès REST est refusée, et l'accès apparaît dans la liste affichée.
- **À vérifier au passage.** À la fusion d'une proposition de retrait, le chemin lu (`proposals/merge.py`) revérifie le digest du fichier de gouvernance, sans rappeler `entity_usage`. Une référence ajoutée entre l'ouverture et la fusion ne serait pas vue. C'est une fenêtre repérée par lecture, pas un retrait fautif observé : écrire le test qui la confirme ou l'infirme avant de corriger.

### A0.2 — Monter la version épinglée du moteur

- **Constat.** `core/pyproject.toml` épingle `skifer` sur le tag `v4.0.0` (27 octobre 2026). Le moteur a publié 4.1.0 et 4.2.0. `skifer/core/op_catalog.py` est identique entre `v4.0.0` et le `main` du moteur (`git diff v4.0.0 origin/main` vide, joué dans le clone du moteur le 8 décembre 2026) : le vocabulaire fermé d'Atlas ne bouge pas.
- **À faire.** Épingler `v4.2.0`. Rejouer `uv run pytest`, puis la chaîne de release : `scripts/build-sidecar.sh`, `uv run pytest -m sidecar`, construction de l'installateur Tauri, `python3 scripts/size-report.py` (seuil d'alerte du sidecar 200 Mo, plafond de l'installateur 250 Mo). Noter la taille avant et après.
- **À savoir.** La 4.2.0 a publié quatre distributions (`skifer-core`, `skifer`, `skifer-engine`, `skifer-databricks`). `analyzer/frontends.py` est livré par `skifer` (couche gouvernée), pas par `skifer-core` : passer à `skifer-core` seul n'est pas possible sans déplacer ce module côté moteur. Vérifier ce que construit un épinglage Git sur le tag, ou épingler les distributions publiées. Ce point n'est pas un préalable de l'étape 1.

## Ce qu'il faut faire dans Skifer

### S0.1 — Une `row_policy` se perd dans une metric view

- **Constat.** `src/skifer/semantic/metric_views.py` recopie `base_filter` dans la metric view (ligne 97) mais ne traduit pas `row_policy`. Sa garde `_reject_unsupported` refuse les relations et le semi-additif, pas ce champ. Un modèle restreint par lecteur dans Board pourrait donc être publié sans restriction vers Genie. Constat par lecture, non reproduit.
- **À faire.** Écrire le test qui publie un modèle portant une `row_policy`. S'il confirme, refuser la traduction avec un motif nommé, comme pour les relations.
- **La transition compte autant.** Une metric view créée avant l'ajout de la politique subsiste : le parcours retire une vue sur un refus de certification, mais une erreur de traduction est enregistrée puis ignorée (`semantic/semantic.py`). Couvrir le cas « vue existante, modèle désormais restreint » et vérifier que l'ancien accès cesse.

### S0.2 — La page d'intégration Atlas est périmée

- **Constat.** `docs/integrations/atlas/README.md` (§4) dit que la version qui porte `skifer semantic validate --schema` n'est pas publiée. Le tag `v4.2.0` la contient.
- **Constat.** La même page dit encore qu'une égalité sur une date ISO est refusée par le résolveur ; le test actuel (`tests/test_atlas_contract.py`) exécute cette requête et vérifie son résultat.
- **À faire.** Corriger la page : version disponible, commande d'installation, épinglage recommandé pour la CI d'Atlas, exemple de la date ISO avec la version à laquelle il s'applique.

## Terminé quand

- Une entité qui n'a qu'un accès REST ne peut plus être retirée, et le test le prouve.
- Atlas tourne sur `v4.2.0`, suites vertes, binaire construit et mesuré.
- Le test de la `row_policy` existe côté moteur, avec le refus s'il confirme le défaut, et une ancienne metric view ne survit pas à l'ajout d'une politique.
- La page d'intégration décrit l'état réel.

## Dehors

- Passer Atlas sur `skifer-core` seul.
- Ajouter la sortie réelle d'Atlas au contrat du moteur : c'est l'étape 1.

## Risques

- Les frontières entre les quatre distributions ont encore bougé après la 4.2.0. Le gain de taille du sidecar se mesure, il ne se promet pas.
