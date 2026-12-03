# Plan 0038 — Initialiser un dépôt existant comme espace

## Objectif
Un dépôt qui a déjà du contenu (pipelines, notebooks, documentation) devient un espace Atlas sans écrire ses fichiers à la main : par une commande pour un développeur, puis depuis « Rejoindre un espace » pour tout utilisateur.

## Contexte
Atlas sait créer un espace neuf puis le rattacher à un dépôt **vide** (plan 0033), ou rejoindre un espace existant (plan 0005). Le 3 décembre 2026, en recette sur l'application installée, rejoindre le dépôt privé `skifer-demo` a répondu « Ce dépôt n'est pas un espace Atlas » : il a fallu y écrire `atlas.yaml` et `governance.yaml` à la main.

## Périmètre
**Dedans** : une fonction du cœur qui produit les deux fichiers d'un espace ; `atlas init` (point 1) ; l'initialisation depuis « Rejoindre un espace », par une pull request (point 2).
**Dehors** : un espace dans un sous-dossier du dépôt (Atlas lit la racine) ; le rattachement d'un espace local à un dépôt non vide (le plan 0033 reste inchangé) ; l'import de documents existants ; tout autre hébergeur que GitHub pour le point 2.

## Décisions du propriétaire (3 décembre 2026)
- La commande d'abord, puis l'écran par-dessus la même fonction.
- Les fichiers d'Atlas restent à la racine du dépôt.
- Depuis l'écran, l'initialisation passe par une pull request, jamais par une écriture directe sur la branche principale.

## Découpage
Un point = une PR, fusionnée sur une CI verte avant d'ouvrir la suivante.

| Point | Objet |
|---|---|
| 1 | Fonction du cœur et commande `atlas init` |
| 2 | « Initialiser ce dépôt » depuis « Rejoindre un espace » |

## Spécification

### Point 1 — `atlas init`
- `atlas init [dossier] --id <identifiant> --name <nom> [--sector <secteur>] [--entity <entité>]… [--account <compte>] [--member-name <nom>] [--main-branch <branche>]`. Le dossier vaut le dossier courant.
- Écrit `atlas.yaml` et `governance.yaml` à la racine du dossier, exactement comme la création d'un espace (plan 0005) : le compte donné est le seul membre, référent de l'espace. Sans `--account`, le compte local (`ATLAS_ACCOUNT`, sinon le nom Git).
- N'exécute aucune commande Git qui modifie le dépôt ou touche le réseau ; la lecture de configuration est permise. La commande dit quoi faire ensuite.
- Refuse, sans rien écrire, si l'un des deux fichiers existe déjà (valide ou non) : on n'écrase ni ne complète un espace à moitié initialisé. Refuse un dossier absent, un identifiant ou une branche invalides.
- Les deux fichiers sont écrits ensemble : si le second ne peut pas l'être, le premier est retiré.
- Sortie : les chemins écrits et la suite (« valider puis pousser ; l'espace se rejoint par l'adresse du dépôt »). Codes de sortie : 0 écrit, 1 refus, 2 usage.
- La création d'un espace (`create_workspace`) passe par la même fonction : un seul endroit produit ces deux fichiers.

### Point 2 — depuis « Rejoindre un espace »
- Quand le clonage réussit mais que le dépôt n'a pas d'`atlas.yaml`, l'écran garde le message actuel et propose « Initialiser ce dépôt comme espace » : nom, identifiant, secteur, entités, sur le modèle du panneau « Créer un espace ».
- Le serveur écrit les deux fichiers sur une branche `atlas/init`, la pousse et ouvre une pull request sous le compte GitHub connecté, qui devient référent. Il n'écrit jamais sur la branche principale.
- L'écran rend le lien de la pull request et la consigne : la fusionner sur GitHub, puis « Cloner et ouvrir ». Rien n'est ajouté au registre local tant que l'espace n'est pas rejoint.
- Refus clairs : pas de droit d'écriture sur le dépôt ; un des deux fichiers déjà présent sur la branche principale ; une branche `atlas/init` sans pull request ; dépôt vide ; hébergeur autre que GitHub. Une pull request d'initialisation déjà ouverte n'est pas un refus : elle est reprise et l'écran en rend le lien. Un dépôt local n'est admis qu'en mode de test (`ATLAS_ALLOW_LOCAL_GIT`), comme pour l'adhésion.
- Le jeton reste dans le flux de connexion jusqu'à l'adhésion, comme pour rejoindre un dépôt privé (plan 0025).

## Critères d'acceptation
1. `atlas init` dans un dossier qui contient d'autres fichiers écrit les deux fichiers ; le dépôt, une fois poussé, se rejoint et donne le rôle de référent au compte indiqué.
2. Les fichiers écrits par `atlas init` et par la création d'un espace sont identiques à l'octet pour les mêmes entrées.
3. Si `atlas.yaml` ou `governance.yaml` existe, rien n'est écrit ni modifié, code de sortie 1.
4. `atlas init` ne lance aucune commande Git qui modifie le dépôt ou touche le réseau.
5. Depuis l'écran, sur un dépôt GitHub sans `atlas.yaml` : une pull request est ouverte, la branche principale est intacte, et après sa fusion « Cloner et ouvrir » rejoint l'espace.
6. Sans droit d'écriture, l'écran le dit et aucune branche n'est créée.
7. Aucun jeton n'apparaît dans une réponse, un message ou un journal.

## Tests
- Core : fonction commune, CLI (cas nominal, refus, octets identiques à la création), route du point 2 contre le faux GitHub.
- Vitest et Playwright : panneau « Rejoindre un espace » (point 2), un scénario par vérification dans `docs/tests/scenarios.md`.

## Dépendances
0005, 0006, 0025, 0033.

## Estimation
**M**. Incertitudes : droits réels sur GitHub (protections de branche, organisations qui restreignent les applications) ; reprise après une pull request d'initialisation fermée sans fusion.

## Mise en œuvre

### Point 1 — `atlas init` (3 décembre 2026)

La fonction commune produit et écrit les deux fichiers pour la création et pour `atlas init`.
La commande initialise un dossier existant sans commande Git qui modifie le dépôt ou touche le réseau ; elle refuse tout fichier Atlas
déjà présent et retire le premier fichier si la seconde écriture échoue. Voir ADR 0082.


### Point 2 — depuis « Rejoindre un espace » (3 décembre 2026)

L'initialisation propose les fichiers sur une branche dédiée et une pull request ; l'adhésion reste une action distincte après fusion. Voir ADR 0083.
Parcours Playwright : `app/e2e/initialisation.spec.ts` (S-0038-05 à S-0038-07), sur un dépôt nu local et sur le faux GitHub.
