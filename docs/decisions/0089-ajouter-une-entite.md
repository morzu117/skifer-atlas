# ADR 0089 — Ajouter une entité depuis l'Administration

Date : 2026-12-07 · Statut : **acceptée** (plan 0041)

## Contexte

Les entités d'un espace sont la liste `entities` d'`atlas.yaml`. Elles ne se saisissent qu'à la création de l'espace. Pendant la recette réelle du 4 décembre 2026, ajouter `nordis-de` a demandé de modifier `atlas.yaml` à la main sur GitHub, puis de synchroniser, sans aucune revue. Or l'éditeur refuse une déclinaison pour une entité inconnue (ADR 0086).

## Décision

- L'Administration a une section **« Entités »** : la liste des entités de l'espace et un bouton « + Entité ».
- **Ajout seul.** Renommer ou retirer une entité est hors périmètre : ses déclinaisons, ses membres et ses points d'accès devraient suivre, ce qui demande sa propre décision.
- Une entité ajoutée part avec le reste des paramètres, par le bouton d'enregistrement (**« Enregistrer et fusionner »** pour un référent seul, **« Enregistrer et créer la proposition »** sinon), dans **la même proposition de gouvernance** que l'écran crée déjà (ADR 0021). Le commit modifie `atlas.yaml` en plus de `governance.yaml` et de `CODEOWNERS`. La justification rédigée par le serveur ajoute une ligne « Entité « nordis-de » ajoutée. ». Un référent seul la fusionne aussitôt, comme le reste (ADR 0008).
- **Validation par le serveur** : identifiant au format slug des identifiants (`[a-z0-9][a-z0-9-]{1,63}`), absent de la liste, différent de `groupe` (réservé à l'entité « Groupe » des membres). Une proposition qui retirerait une entité existante est refusée.
- Après la fusion, la synchronisation relit `atlas.yaml`, et l'entité sert partout : déclinaisons, membres, filtres et comparaison.
- **Un identifiant seul**, sans nom lisible : un nom lisible changerait le format d'`atlas.yaml` et tous les écrans qui affichent une entité. Il reste à shaper (`docs/features-a-shaper.md`, feature 2).

## Conséquences

- On n'a plus besoin d'écrire `atlas.yaml` à la main, et l'ajout d'une entité passe désormais par la revue.
- Une proposition de gouvernance peut ne modifier que `atlas.yaml` : « aucune modification » ne s'applique plus seulement à `governance.yaml`.
