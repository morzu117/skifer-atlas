# ADR 0086 — Identité d'une déclinaison

Date : 2026-12-04 · Statut : **acceptée** (issue #249)

## Contexte

L'issue #249 révèle qu'un YAML collé peut désigner une entité différente de celle de son identifiant ; la soumission signalait alors à tort une version de départ périmée.

## Décision

L'identifiant d'une déclinaison est `<variant_of.id>--<entity>` et son entité appartient à celles d'`atlas.yaml`. L'éditeur vérifie aussi que l'identifiant correspond au document ouvert. Ces erreurs bloquent la validation et la soumission, avant le contrôle de version.

## Conséquences

Le problème désigne `/data_product/id` pour rendre visible l'identifiant attendu ; une entité inconnue désigne `/entity`. Les brouillons restent enregistrables pendant leur correction. Une proposition refusée ne crée aucune branche.
