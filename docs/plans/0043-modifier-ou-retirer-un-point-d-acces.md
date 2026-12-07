# Plan 0043 — Modifier ou retirer un point d'accès depuis l'écran Connexions

## Objectif
Corriger ou retirer un point d'accès déclaré sans écrire `access_points.yaml` à la main : par exemple passer `dbx-fr` en point « Groupe », puis retirer le doublon `dbx-de`.

## Contexte
Feature 4 de `docs/features-a-shaper.md`, question 3, tranchée le 7 décembre 2026 : « oui ». Elle complète le plan 0042 (point « Groupe »). Décision : ADR 0091.

## Périmètre
**Dedans** :
- les actions « Modifier » et « Retirer » sur chaque point d'accès déclaré de l'écran Connexions ;
- la proposition de retrait côté serveur ;
- l'effacement des tokens orphelins au chargement de l'écran ;
- la maquette 10.6 et le style guide.

**Dehors** :
- changer l'identifiant ou la plateforme d'un point (on retire puis on déclare) ;
- les points REST, qui ont leur propre registre (ADR 0054) ;
- toute écriture directe sur la branche principale.

## Décisions du propriétaire (7 décembre 2026)
Question 3 de la feature 4 : pouvoir modifier un point d'accès depuis l'écran Connexions. Le retrait est ajouté parce qu'il en est la paire naturelle, et qu'il faut pour supprimer `dbx-de`.

## Spécification

### Serveur
- La modification passe par la route de déclaration existante (`POST …/connections`, `create_access_point_proposal`), qui remplace déjà un point de même identifiant. La plateforme d'un point existant ne peut pas changer : 422 `invalid_access_point`, avec un message explicite.
- Retrait : nouvelle route `POST …/connections/{ap}/removal` (corps `{"justification": …}`), qui crée une proposition « Retrait du point d'accès <id> » retirant le point de `access_points.yaml`.
  - Le bloc de proposition a `nature: access_points` et `removed: true`.
  - Point inconnu : 404 `not_found`.
  - Justification vide : 422.
  - Droits : contributeur.
- Tokens orphelins : au chargement de l'écran (`GET …/connections`), une entrée du coffre `<espace>/<id>` dont l'identifiant n'est plus déclaré ni en brouillon de connexion est effacée. On ne contacte pas la plateforme, puisque le point n'existe plus. On efface aussi l'entrée de `logins.json`.

### App
- Chaque ligne de point déclaré, hors REST, a « Modifier » et « Retirer », avec les noms accessibles « Modifier le point d'accès <id> » et « Retirer le point d'accès <id> ».
- « Modifier » ouvre le panneau du point d'accès avec le titre « Modifier le point d'accès <id> ».
  - Les champs sont pré-remplis avec les valeurs déclarées. L'identifiant et la plateforme sont affichés en lecture seule.
  - L'entité propose « Groupe » et les entités de l'espace.
  - Le bouton s'appelle « Proposer la modification », et la justification est obligatoire.
  - Si rien n'a changé, le bouton est inactif.
- « Retirer » ouvre un panneau de confirmation :
  - titre « Retirer le point d'accès <id> ? » ;
  - texte : « Une proposition retire ce point d'accès. Les tokens rangés sur ce poste seront effacés une fois la proposition fusionnée. » ;
  - justification obligatoire et bouton danger « Proposer le retrait ».
- Après soumission, le panneau affiche « Proposition n° X ouverte » et un lien vers elle, comme une déclaration.
- Maquette `docs/design/screens/10.6-connexions.html` et section 10.6 du style guide complétées ; toute couleur ou taille passe par les tokens.

## Critères d'acceptation
1. « Modifier » sur `dbx-fr`, entité changée en « Groupe », justification, « Proposer la modification » : une proposition remplace le point. Une fois fusionnée, `access_points.yaml` décrit `dbx-fr` sans `entity`, et la ligne affiche « Groupe ».
2. La plateforme et l'identifiant ne se modifient pas dans le panneau. Par l'API, changer la plateforme d'un point existant répond 422 sans créer de branche.
3. « Retirer » sur `dbx-de`, justification, « Proposer le retrait » : une proposition retire le point. Une fois fusionnée, la ligne disparaît, et le token de `dbx-de` au coffre est effacé au chargement suivant de l'écran.
4. Sans justification, aucune des deux propositions ne part.
5. Après le retrait de `dbx-de`, une comparaison de nordis-de utilise le point « Groupe » s'il existe (plan 0042), sinon répond `no_access_point`.

## Tests
- pytest : modification, avec la plateforme figée ; route de retrait (succès, point inconnu, justification vide, droits) ; effacement des tokens orphelins sans appel réseau ; bloc de proposition `removed`.
- Vitest : actions de ligne, panneau pré-rempli et champs figés, bouton inactif sans changement, panneau de retrait.
- Playwright (agent Claude distinct) : critères 1 à 5 par le vrai geste, scénarios S-0043-xx ; une version WebKit pour la saisie dans le panneau de modification.

## Dépendances
0008, 0020 (écran Connexions), 0042 ; ADR 0011, 0020, 0090, 0091.

## Estimation
**S** à **M**.


## Mise en œuvre

La déclaration existante refuse un changement de plateforme et le retrait ouvre une proposition de nature `access_points` avec `removed: true`. Le panneau de déclaration sert aussi à modifier un point ; un panneau distinct confirme le retrait. Les deux demandent une justification.

Un index local sans secret conserve les identifiants connus : au chargement, les entrées absentes du registre et de l'index des brouillons sont supprimées localement, sans révocation réseau, uniquement si le registre est présent et validé sans diagnostic. Le retrait d'un espace purge aussi cet index et les entrées du coffre qu'il permet de retrouver. Les anciens tokens que le trousseau ne permet pas d'énumérer et qui n'ont jamais été indexés restent indétectables. Un coffre indisponible n'empêche pas l'affichage des points.

Les tests pytest et Vitest ciblés couvrent ces parcours ; les scénarios Playwright et le critère 5 sont pris en charge séparément avec le plan 0042.
