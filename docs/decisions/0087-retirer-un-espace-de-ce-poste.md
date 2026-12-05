# ADR 0087 — Retirer un espace de ce poste

Date : 2026-12-05 · Statut : **acceptée** (plan 0039)

## Contexte

L'ADR 0039 posait qu'« Atlas ne retire pas d'espace » : aucune opération ne supprimait un clone qu'elle n'avait pas créé. La recette réelle du 4 décembre 2026 a montré la limite de ce choix. Les espaces créés pour essai (par exemple « test databricks », 0 entité, 0 domaine) restent pour toujours sur l'accueil.

## Décision

- **Retrait local seulement.** « Retirer de ce poste » efface tout ce que l'espace laisse sur la machine :
  - son entrée du registre `workspaces.yaml` ;
  - son dossier `workspaces/<id>/` : clone, base DuckDB, brouillons de l'éditeur, mises en page ;
  - ses entrées dans `logins.json` et `connection-drafts.json` ;
  - toutes ses entrées `<id>/…` au coffre : tokens des points d'accès, brouillons de connexion, jeton GitHub ;
  - son état en mémoire : flux OAuth, limitation de la synchronisation automatique, caches d'analyse et connexions DuckDB.
- **Le dépôt distant n'est jamais touché.** Atlas n'écrit aucune suppression sur l'hébergeur (plan 0034). Un espace rattaché reste rejoignable par « Rejoindre un espace » ; c'est aussi ainsi qu'on réinstalle la démo.
- **Révocation au mieux.** Avant d'effacer un token, Atlas le révoque chez la plateforme quand elle le permet, comme « Révoquer » sur l'écran Connexions. Un échec de révocation ne bloque pas le retrait ; il est signalé.
- **Pertes annoncées avant d'agir.** Atlas les calcule et les affiche :
  - les commits locaux absents du dépôt distant ;
  - les brouillons non soumis de l'éditeur ;
  - l'espace jamais rattaché, dont le clone local est le seul exemplaire.

  S'il y a une perte, la confirmation demande de taper le nom de l'espace, et le serveur exige ce nom. Sans perte, un simple bouton « Retirer » suffit.
- **Aucun rôle requis.** Chacun retire un espace pour lui-même, quel que soit son rôle.
- **Pas de retrait pendant une opération en cours.** Le retrait prend le verrou du registre et celui du clone (ADR 0039). Une synchronisation ou une comparaison en cours le fait refuser avec `workspace_busy`.

Cette décision remplace, dans l'ADR 0039, la phrase « Atlas ne retire pas d'espace ». Le reste de l'ADR 0039 est inchangé : aucune autre opération ne supprime un clone qu'elle n'a pas créé.

## Conséquences

- Un espace retiré puis rejoint repart d'un état propre : aucun token, brouillon ni cache de l'ancien passage ne subsiste.
- Le trousseau du système ne sait pas toujours énumérer ses entrées. Le retrait efface donc les entrées qu'il connaît (points d'accès déclarés, index des brouillons de connexion, jeton GitHub, morceaux d'entrées longues), comme le fait déjà la révocation.
- Si le dossier ne peut pas être supprimé (fichier verrouillé sous Windows, par exemple), l'espace est quand même retiré de l'accueil. Le dossier restant est nettoyé plus tard et n'empêche pas de rejoindre le même espace à nouveau.
- Si le renommage et la suppression du dossier initial échouent tous deux, `workspaces/.locks/<id>.retired` signale qu'il provient d'un retrait. Sous le verrou du clone et après vérification de l'absence au registre, le démarrage ou la prochaine adhésion tente de le déplacer en `.retire-*` et supprime le marqueur. Si le déplacement reste impossible, l'adhésion demande de fermer le programme qui utilise le dossier. Sans marqueur, un dossier existant reste protégé.
- Le verrou du clone d'un espace est dans `workspaces/.locks/<id>.lock`, hors du dossier déplacé. Il reste stable pendant le retrait et la nouvelle adhésion, et son descripteur ouvert n'empêche pas le renommage sous Windows. Les marqueurs verrouillés de comparaison sont dans ce même répertoire ; un retrait les consulte sous le verrou du clone, y compris entre processus. Cette disposition remplace celle du fichier `repo.lock` de l'ADR 0039 pour les espaces.
- Les synchronisations manuelles et automatiques tiennent aussi `workspaces/.locks/<id>.sync.lock` pendant leur exécution. L'aperçu consulte ce marqueur et ceux des comparaisons sans assimiler une lecture qui tient le clone à une opération occupée ; un verrou séparé sérialise les sondes entre processus. Le retrait attend le verrou du clone jusqu'à 15 secondes et vérifie les marqueurs pendant et après l'attente ; le dialogue relit l'aperçu toutes les deux secondes pendant que l'espace est occupé.
