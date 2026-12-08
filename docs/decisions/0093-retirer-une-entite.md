# ADR 0093 — Retirer une entité inutilisée

Date : 2026-12-08 · Statut : **acceptée** (plan 0045)

## Contexte

Depuis le plan 0041, on ajoute une entité depuis l'Administration, et depuis le plan 0044 on lui donne un nom lisible et un périmètre. Le retrait restait à décider (feature 2 de `docs/features-a-shaper.md`). Une entité est référencée par :
- les déclinaisons (chemin `variants/<kpi>/<entité>.yaml`, `entity`, identifiant `<kpi>--<entité>`) ;
- l'entité des membres (`governance.yaml`) ;
- celle des points d'accès (`access_points.yaml`) ;
- les propositions ouvertes ;
- l'historique local des comparaisons de chaque poste.

## Décision (propriétaire, 8 décembre 2026)

- **Pas de renommage d'identifiant** pour l'instant. Le nom lisible (ADR 0092) couvre l'affichage. Le renommage reste dans la liste des features.
- **Retrait seulement si l'entité n'est plus utilisée.** Le serveur refuse, sans rien écrire, tant que l'entité est référencée par :
  - une déclinaison sur la branche principale ;
  - un membre de la gouvernance ;
  - un point d'accès déclaré ;
  - une proposition ouverte qui porte sur une déclinaison de cette entité.

  Le refus (`entity_in_use`, 409) liste chaque référence. Pas de retrait en cascade.
- Le retrait passe par **la proposition de gouvernance** de l'Administration, comme l'ajout et la modification (ADR 0089, 0092). Il retire l'entrée d'`atlas.yaml`, sous forme d'identifiant ou d'objet, et conserve le reste du fichier à l'octet près.
- **L'historique local** des comparaisons de l'entité est gardé tel quel. Il reste consultable sous son identifiant, sans le nom lisible.

## Conséquences

- On peut nettoyer une entité créée par erreur ou abandonnée, sans risque pour les documents.
- Pour retirer une entité encore utilisée, on retire d'abord ses déclinaisons, ses membres et ses points d'accès par leurs propres gestes. L'Administration liste ce qu'il reste à faire.
