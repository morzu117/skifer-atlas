# Plan 0045 — Retirer une entité inutilisée

## Objectif
Retirer depuis l'Administration une entité qui n'est plus utilisée, et dire précisément ce qui retient une entité encore utilisée.

## Contexte
Feature 2 de `docs/features-a-shaper.md`, sur le retrait. Décision : ADR 0093.

## Périmètre
**Dedans** :
- le retrait d'une entité par la proposition de gouvernance ;
- la détection des références qui l'empêchent, côté serveur ;
- l'affichage de ces références dans l'Administration.

**Dehors** :
- le renommage d'un identifiant (reporté) ;
- le retrait en cascade des déclinaisons, membres ou points d'accès ;
- toute modification de l'historique local des comparaisons.

## Décisions du propriétaire (8 décembre 2026)
1. Renommer : plus tard.
2. Retirer : refusé tant que l'entité est référencée, avec la liste de ce qui la retient ; pas de cascade.
3. Historique local : gardé tel quel.

## Spécification

### Serveur
- `admin_state` renvoie, pour chaque entité, `in_use` : la liste de ses références, chacune sous la forme `{kind, id, label}`. Les `kind` possibles :
  - `variant`, avec l'identifiant de document et le libellé du KPI, lu sur la branche principale ;
  - `member`, avec le compte et le nom ;
  - `access_point`, avec l'identifiant ;
  - `proposal`, avec le numéro et le titre, pour une proposition ouverte qui cible une déclinaison de l'entité.

  Les propositions sont lues comme le fait déjà l'écran Propositions, sans appel réseau supplémentaire si la file est en cache. Si l'hébergeur ne répond pas, `proposals_unknown: true` et l'Administration le dit.
- L'enregistrement de l'Administration accepte `entities_removed: [<id>…]`.
- Avant toute écriture, le serveur recalcule les références sur la branche principale à jour, en tenant compte des changements de la même proposition : un membre dont l'entité change dans cette proposition ne retient plus l'entité. Si une référence subsiste, il répond 409 `entity_in_use`, avec la liste des références dans `details`.
- `atlas.yaml` : l'entrée est retirée sous forme d'identifiant ou d'objet, en conservant le reste du fichier à l'octet près, pour les formes couvertes par les plans 0041 et 0044 : bloc, flux, CRLF, objets.
- La justification rédigée ajoute « Entité « <id> » retirée. ».

### App
- Section « Entités » : chaque entité a « Retirer », avec le nom accessible « Retirer l'entité <id> ».
- Pour une entité **utilisée**, « Retirer » est inactif. Une description dit « Utilisée par : » suivi de la liste lisible des références : « déclinaison Revenu net », « membre Anna K. », « point d'accès dbx-de », « proposition n° 12 ». Une référence encore inconnue (hébergeur injoignable) le dit.
- Pour une entité **inutilisée**, « Retirer » la marque « Retirée », barrée, avec « Annuler », jusqu'à « Enregistrer et fusionner » ou « Enregistrer et créer la proposition ».
- Un membre dont on change l'entité dans le même enregistrement libère l'entité : le bouton se réactive aussitôt.

## Critères d'acceptation
1. Une entité inutilisée, ajoutée par erreur, se retire. Une fois la proposition fusionnée, `atlas.yaml` ne la contient plus, et le reste du fichier est identique à l'octet près.
2. Une entité qui a une déclinaison ne se retire pas : le bouton est inactif, la déclinaison est citée, et l'API répond 409 `entity_in_use` sans créer de branche.
3. Même chose pour un membre, pour un point d'accès et pour une proposition ouverte.
4. Changer l'entité du dernier membre qui l'utilisait, puis retirer l'entité dans le même enregistrement, réussit.
5. L'historique local des comparaisons de l'entité retirée reste consultable dans l'écran Comparaison.

## Tests
- pytest : chaque type de référence ; combinaison dans la même proposition ; écriture d'`atlas.yaml` à l'octet près, sous forme d'identifiant et d'objet ; justification ; hébergeur injoignable.
- Vitest : bouton inactif et description, Retirée et Annuler, réactivation.
- Playwright (agent Claude distinct) : critères 1 à 5 par le vrai geste, scénarios S-0045-xx ; une version WebKit si un geste y est sensible.

## Dépendances
0017, 0041, 0043, 0044 ; ADR 0021, 0089, 0092, 0093.

## Estimation
**S** à **M**.

## Mise en œuvre

8 décembre 2026. L'Administration expose les références des entités et signale une liste de propositions inaccessible. Avant la création d'un commit, la proposition de gouvernance vérifie sur la branche principale synchronisée les déclinaisons, les points d'accès, les propositions ouvertes et les membres de la gouvernance proposée ; une vérification des propositions impossible interdit le retrait. Le retrait est inclus dans la justification et modifie uniquement l'entrée concernée d'`atlas.yaml`.

L'interface explique les références, permet de marquer une entité inutilisée comme retirée et d'annuler ce choix, et tient compte immédiatement des changements de membres. L'historique local des comparaisons n'est pas modifié. Les tests ciblés couvrent les références, le refus sans branche, la combinaison avec un changement de membre, les différentes formes YAML et les gestes de l'interface. La recette Playwright reste confiée à l'agent distinct.
