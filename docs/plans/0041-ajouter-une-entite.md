# Plan 0041 — Ajouter une entité depuis l'Administration

## Objectif
Ajouter une entité à un espace existant depuis l'application, par une proposition de gouvernance, sans modifier `atlas.yaml` à la main.

## Contexte
Feature 2 de `docs/features-a-shaper.md`, issue de la recette réelle du 4 décembre 2026. Décision : ADR 0089.

## Périmètre
**Dedans** : section « Entités » de l'Administration, ajout d'une entité, écriture d'`atlas.yaml` dans la proposition de gouvernance, validation par le serveur, justification rédigée, maquette 10.7 et style guide.
**Dehors** : renommer ou retirer une entité ; nom lisible d'une entité ; périmètre d'une entité (feature 4) ; modification d'`atlas.yaml` autre que `entities`.

## Décisions du propriétaire (4 et 7 décembre 2026)
Ajout seul pour commencer ; par la proposition de gouvernance, comme le reste de l'Administration ; section « Entités » de l'Administration. Le nom lisible est reporté (ADR 0089).

## Spécification

### Serveur
- `admin_state` renvoie aussi `entities` : la liste d'`atlas.yaml` sur la branche principale.
- L'enregistrement de l'Administration accepte un champ facultatif `entities_added: [<identifiant>…]` à côté des données de gouvernance.
- Validation, avant toute écriture, avec un refus 422 `invalid_entity` qui nomme l'identifiant fautif :
  - format slug (`[a-z0-9][a-z0-9-]{1,63}`) ;
  - pas déjà présent ;
  - pas de doublon dans la demande ;
  - différent de `groupe`.
- `create_governance_proposal` :
  - écrit, dans le même commit, `atlas.yaml` avec les entités ajoutées en fin de liste, l'ordre existant conservé, les autres champs inchangés ;
  - refuse `no_change` seulement si ni la gouvernance ni les entités ne changent ;
  - le bloc de proposition porte les deux chemins modifiés.
- Justification rédigée : une ligne par entité ajoutée, « Entité « <id> » ajoutée. », dans la liste « Paramètres modifiés depuis l'administration de l'espace : ».
- Droits : ceux de l'Administration (référent de l'espace).

### App
- Administration, section « Entités » :
  - liste des entités, en mono ;
  - bouton « + Entité », qui ouvre un champ « Identifiant de l'entité » avec l'aide « Minuscules, chiffres et tirets, ex. nordis-de. » ;
  - validation à la saisie, avec les mêmes règles que le serveur et des messages en français ;
  - une entité ajoutée apparaît dans la liste avec le badge « Nouvelle » jusqu'à l'enregistrement. « Annuler » la retire.
- Une entité ajoutée est tout de suite proposée dans le formulaire d'un membre (« Entité »), avant même l'enregistrement, comme un domaine ajouté.
- Le bouton d'enregistrement, « Enregistrer et fusionner » (référent seul) ou « Enregistrer et créer la proposition » (ADR 0021), envoie `entities_added`. Le résultat (proposition créée, ou fusionnée si le référent est seul) s'affiche comme aujourd'hui.
- Maquette `docs/design/screens/10.7-administration.html` et section 10.7 du style guide complétées ; toute couleur ou taille passe par les tokens.

## Critères d'acceptation
1. Le référent seul ajoute `nordis-de` puis clique « Enregistrer et fusionner » : la proposition est fusionnée et `atlas.yaml` sur la branche principale liste `nordis-de` après les entités existantes. Le reste du fichier est inchangé.
2. Après la fusion, « Nouvelle déclinaison » sur la fiche d'un KPI propose `nordis-de`, et la déclinaison se crée.
3. Avec un autre référent, la proposition reste ouverte. Sa justification contient « Entité « nordis-de » ajoutée. ». Le diff de la proposition montre `atlas.yaml`.
4. Un identifiant invalide (majuscules, espace, déjà présent, `groupe`) est refusé à la saisie et, par l'API, en 422 `invalid_entity`, sans rien écrire.
5. Ajouter une entité sans autre changement crée bien une proposition, et pas un refus « aucune modification ».
6. « Annuler » retire une entité ajoutée et non enregistrée.

## Tests
- pytest : validation (format, doublon, `groupe`, retrait refusé) ; commit à deux fichiers et `atlas.yaml` inchangé hors `entities` ; `no_change` ; justification ; référent seul (fusion) et à plusieurs (proposition ouverte) ; synchronisation qui relit les entités.
- Vitest : section Entités (ajout, validation, Annuler, badge), formulaire d'un membre, envoi d'`entities_added`.
- Playwright (agent Claude distinct) : critères 1 à 6 par le vrai geste, scénarios S-0041-xx ; une version WebKit pour la saisie de l'identifiant.

## Dépendances
0017 (Administration), 0023, 0006 ; ADR 0021, 0086, 0089.

## Estimation
**S** à **M**.

## Mise en œuvre

7 décembre 2026. `core/src/skifer_atlas/admin.py`, `api/routes/governance.py` et `proposals/create.py` exposent les entités, valident les ajouts sur la branche principale et les incluent dans la proposition et sa justification. L'écriture initiale sérialise tout le YAML : pour préserver les octets hors de la liste, l'ajout modifie uniquement le texte de la séquence existante, y compris pour les listes compactes et les fins de ligne CRLF. Les identifiants interprétés spécialement par YAML sont cités.

`app/src/screens/Administration.tsx` et `app/src/api.ts` gèrent la liste, le formulaire, l'annulation, le brouillon et l'envoi. Le diff graphique des propositions ne couvre pas la gouvernance : `app/src/screens/Proposals.tsx` affiche donc les chemins du bloc de proposition, dont `atlas.yaml`. La maquette et le guide 10.7 documentent le geste. Les tests ciblés sont dans `core/tests/repo/test_admin_entities.py`, `app/src/screens/Administration.test.tsx` et `app/src/screens/Proposals.test.tsx`.
