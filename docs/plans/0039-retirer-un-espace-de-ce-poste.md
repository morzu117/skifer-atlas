# Plan 0039 — Retirer un espace de ce poste

## Objectif
Retirer de l'accueil un espace dont on n'a plus besoin, sans laisser sur le poste ni son dossier, ni ses tokens et clefs, et sans jamais toucher le dépôt distant.

## Contexte
Recette réelle du 4 décembre 2026 : un espace créé pour essai (« test databricks ») ne peut plus être retiré. L'ADR 0039 l'interdisait par construction. La feature 1 de `docs/features-a-shaper.md` en a fixé le cadrage, et l'ADR 0087 la décision.

## Périmètre
**Dedans** : calcul des pertes, retrait local par l'API, menu de la carte et dialogue de confirmation sur l'accueil, nettoyage du coffre et des index locaux, révocation au mieux, maquette et style guide.
**Dehors** : toute écriture sur le dépôt distant (suppression de dépôt ou de branche) ; le retrait d'un membre de la gouvernance (plan 0023) ; une commande CLI ; la corbeille ou l'annulation après retrait (on rejoint de nouveau l'espace) ; le passage des fixtures e2e (`app/e2e/isolation.ts`) à la nouvelle route, laissé à un suivi.

## Décisions du propriétaire (4 et 5 décembre 2026)
- Retrait local seulement : le dépôt distant n'est pas touché.
- Avertissement des commits non poussés, et aussi des brouillons non soumis et de l'espace jamais rattaché.
- Confirmation : taper le nom de l'espace seulement s'il y a une perte, sinon un simple « Retirer ».
- Suppression des codes et clefs associés, avec révocation chez la plateforme quand c'est possible, sans bloquer le retrait.
- Geste : menu « … » sur la carte de l'accueil, entrée « Retirer de ce poste ».
- La démo se retire comme les autres espaces ; on la retrouve par « Rejoindre un espace ».

## Spécification

### API
- `GET /api/workspaces/{ws}/removal`, derrière le token comme tout `/api`, renvoie un aperçu sans rien modifier :
  - `name`, `git_remote` (ou `null`), `attached` (booléen) ;
  - `unpushed_commits` : nombre de commits des branches locales absents de toute référence distante (`git rev-list --count --branches --not --remotes`). Pour un espace jamais rattaché, le nombre de commits de la branche principale ;
  - `drafts` : brouillons de l'éditeur dans `.atlas/drafts/`, avec leur identifiant et leur libellé, y compris les révisions de propositions ;
  - `credentials` : identifiants des points d'accès et des entrées (GitHub, brouillons de connexion) qui ont quelque chose au coffre, sans aucune valeur secrète ;
  - `losses` : booléen, vrai si `unpushed_commits > 0`, si `drafts` n'est pas vide ou si l'espace n'est pas rattaché ;
  - `busy` : booléen, vrai si une synchronisation ou une comparaison est en cours.
- `DELETE /api/workspaces/{ws}`, avec le corps facultatif `{"confirm_name": "<nom exact de l'espace>"}` :
  - si `losses` est vrai et que `confirm_name` ne vaut pas exactement le nom : 422 `confirmation_required`, rien n'est modifié ;
  - espace occupé : 409 `workspace_busy`, rien n'est modifié ;
  - espace inconnu : 404 `not_found` ;
  - succès : 200 `{"removed": true, "git_remote": …, "revoked": [ids], "revocation_failed": [ids], "folder_left": bool}`.
- Aucun rôle requis. Le dépôt distant n'est jamais contacté, sauf pour les appels de révocation aux plateformes.

### Ordre du retrait (cœur)
1. Sous le verrou du clone puis du registre (ordre de l'ADR 0039), revérifier l'existence de l'espace, l'état « occupé » et la confirmation : les pertes sont recalculées sous le verrou.
2. Révoquer au mieux chaque token de point d'accès, par le chemin existant `connections.revoke`. Les échecs vont dans `revocation_failed`.
3. Effacer toutes les entrées `<id>/…` connues au coffre (points d'accès, morceaux `:<n>`, brouillons de connexion de l'index, `GITHUB_ENTRY`), ainsi que les entrées de `logins.json` et de `connection-drafts.json`.
4. Purger l'état en mémoire pour cet identifiant : flux OAuth et SSO, limitation de la synchronisation automatique, cache d'analyse, connexions DuckDB ouvertes. Les fermer avant de supprimer le dossier : sous Windows, un fichier ouvert empêche la suppression.
5. Retirer l'entrée du registre.
6. Renommer `workspaces/<id>/` en `workspaces/.retire-<id>-<horodatage>/`, puis le supprimer. Si la suppression échoue, `folder_left: true` : un dossier `.retire-*` restant est supprimé au démarrage suivant du serveur et n'empêche pas de rejoindre le même identifiant.

### Accueil (app)
- Chaque carte a un bouton « … » (`aria-label` « Actions de l'espace <nom> ») qui ouvre un menu avec une seule entrée, « Retirer de ce poste ». Le bouton ne déclenche pas l'ouverture de l'espace.
- Le dialogue « Retirer « <nom> » de ce poste ? » charge l'aperçu, puis montre :
  - ce qui sera effacé de ce poste (dossier local, tokens et clefs, avec leur nombre) ;
  - ce qui est conservé : « Le dépôt <git_remote> n'est pas modifié ; l'espace reste rejoignable depuis « Rejoindre un espace ». » ;
  - les pertes, dans un bandeau orange : « n commits non poussés », « n brouillons non soumis » (avec leurs libellés), « Cet espace n'a jamais été rattaché à un dépôt : son historique sera perdu. » ;
  - avec perte, un champ « Tapez le nom de l'espace pour confirmer », et le bouton danger « Retirer de ce poste » reste inactif tant que le nom ne correspond pas exactement. Sans perte, le bouton est actif tout de suite ;
  - « Annuler » ferme le dialogue sans rien changer.
- Si l'espace est occupé, le dialogue le dit et le bouton reste inactif.
- Après le retrait, la carte disparaît et un bandeau confirme « Espace « <nom> » retiré de ce poste. ». Si l'espace était rattaché, le bandeau ajoute qu'on peut le rejoindre à nouveau, avec l'adresse du dépôt. Il signale aussi les révocations échouées (« à révoquer à la main chez <plateforme> ») et un dossier resté sur le disque.
- Les erreurs passent par `explain()` et ses messages : `confirmation_required`, `workspace_busy`.
- Maquette : menu et dialogue ajoutés à `docs/design/screens/10.0-accueil-espaces.html`. Style guide : section 10.0 complétée. Toute couleur ou taille passe par les tokens.

## Critères d'acceptation
1. Un espace sans perte se retire en deux clics (menu, puis « Retirer de ce poste ») : la carte disparaît, le dossier, l'entrée du registre et les entrées du coffre n'existent plus, et le dépôt distant est inchangé.
2. Avec un commit local non poussé, le dialogue l'annonce et exige le nom exact. Le serveur refuse un DELETE sans le bon nom (422 `confirmation_required`) sans rien modifier.
3. Un brouillon non soumis de l'éditeur est annoncé par son libellé ; un espace jamais rattaché est annoncé comme tel.
4. Les tokens des points d'accès sont révoqués chez la plateforme quand elle le permet. Une révocation qui échoue n'empêche pas le retrait et elle est signalée.
5. Un espace retiré puis rejoint de nouveau repart d'un état propre : aucun ancien token, brouillon ou état de synchronisation.
6. Pendant une synchronisation ou une comparaison en cours, le retrait est refusé (409 `workspace_busy`) et rien n'est modifié.
7. Un dossier impossible à supprimer n'empêche ni le retrait de l'accueil, ni l'adhésion suivante au même espace.
8. Aucun token ni aucune valeur secrète n'apparaît dans l'aperçu, une réponse ou un journal.

## Tests
- Core (pytest) : aperçu (commits non poussés, brouillons, espace non rattaché, `busy`) ; DELETE (succès, confirmation exigée, espace occupé, espace inconnu) ; effacement du coffre en mémoire et des index ; révocation contre le faux Databricks, en succès et en échec ; retrait puis nouvelle adhésion ; dossier verrouillé simulé ; nettoyage des `.retire-*` au démarrage.
- Vitest : menu de la carte, dialogue (avec et sans pertes, nom exact, espace occupé, erreurs), bandeau de fin.
- Playwright (écrit par un agent Claude distinct) : chaque critère par le vrai geste, un scénario par vérification dans `docs/tests/scenarios.md` (S-0039-xx), et une version WebKit pour la saisie du nom et le menu.

## Dépendances
0005, 0008, 0025, 0034 ; ADR 0039 et 0087.

## Estimation
**M**. Incertitudes : énumération du trousseau du système selon l'OS ; fichiers ouverts sous Windows (DuckDB, Git) au moment de la suppression.
