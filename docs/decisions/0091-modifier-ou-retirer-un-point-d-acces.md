# ADR 0091 — Modifier ou retirer un point d'accès depuis l'écran Connexions

Date : 2026-12-07 · Statut : **acceptée** (plan 0043)

## Contexte

L'écran Connexions sait déclarer un point d'accès, par une proposition sur `access_points.yaml` (ADR 0020). Le serveur sait déjà remplacer un point existant, mais aucun geste ne le permet. Pour passer `dbx-fr` en point « Groupe » (ADR 0090), puis supprimer le doublon `dbx-de` créé pendant la recette, il fallait écrire le fichier à la main. Décision du propriétaire du 7 décembre 2026 : pouvoir modifier un point d'accès depuis l'écran.

## Décision

- Chaque ligne de point d'accès déclaré a deux nouvelles actions : **« Modifier »** et **« Retirer »**.
- **Modifier** ouvre le panneau du point d'accès, pré-rempli. L'identifiant et la plateforme sont figés, puisqu'ils identifient le point, son token au coffre et ses propositions. Les autres champs se modifient, y compris l'entité, qui peut devenir « Groupe ». La soumission crée une proposition « Point d'accès <id> (<plateforme>) » qui remplace le point, avec justification obligatoire, comme une déclaration.
- **Retirer** demande une justification, puis crée une proposition qui retire le point de `access_points.yaml`. Les tokens déjà rangés au coffre ne sont pas touchés par la proposition. Une fois la proposition fusionnée, ils n'ont plus de point d'accès, et le prochain chargement de l'écran les efface (comme « Oublier » un brouillon de connexion).
- Les deux gestes passent par la revue, comme la déclaration : contributeur pour proposer, référent de l'espace pour fusionner (ADR 0008). Rien n'est écrit sur la branche principale sans proposition.
- Un point modifié qui change d'hôte, de SQL warehouse, de compte ou de projet garde son token. Si la plateforme le refuse ensuite, l'écran le montre comme expiré, et il suffit de se reconnecter.

## Conséquences

- On ne modifie plus `access_points.yaml` à la main pour corriger ou retirer un point d'accès.
- Le retrait d'un point n'invalide aucun document. Les déclinaisons désignent une plateforme et une entité, pas un point d'accès. Une comparaison choisira alors un autre point (ADR 0090) ou répondra `no_access_point`.
