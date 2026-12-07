# Plan 0040 — Justification de soumission pré-remplie

## Objectif
Ne plus ressaisir, à la soumission d'une déclinaison, ce que son document explique déjà.

## Contexte
Feature 3 de `docs/features-a-shaper.md`, issue de la recette réelle du 4 décembre 2026. Décision : ADR 0088.

## Périmètre
**Dedans** : le pré-remplissage du champ « Justification » du panneau « Soumettre la proposition » pour une déclinaison (surcharge ou from scratch) ; la reprise d'un texte retouché à la réouverture du panneau ; le style guide (section 10.3).
**Dehors** :
- toute modification du format ou de la règle « une justification par surcharge » (brief § 4) ;
- un résumé rédigé ou produit par un modèle ;
- la saisie de la justification d'une surcharge dans le panneau du nœud ;
- l'enregistrement de la justification dans le brouillon ;
- les KPI, concepts et révisions de proposition.

## Décisions du propriétaire (4 et 7 décembre 2026)
Recommandations de la feature 3 retenues : pré-remplir plutôt que supprimer le champ ; concaténation ; justification par surcharge toujours obligatoire ; un texte retouché n'est pas écrasé.

## Spécification
- Fonction pure côté app, par exemple `draftJustification(document)` dans `app/src/editor/`, testée seule :
  - document `kind: variant` : `justification` du document, puis, si `overrides` n'est pas vide, une ligne vide et une ligne par surcharge, dans l'ordre du document : `- <node> · <replace.label> — <justification>`, ou `- <node> — <justification>` sans libellé (surcharge de sémantique, nœud sans libellé) ;
  - les justifications vides ou absentes sont omises (une surcharge sans justification ne produit pas de ligne) ; une ligne dont la justification est identique à celle de la déclinaison ou à une ligne précédente n'est pas répétée ;
  - tout autre document, ou un document illisible : chaîne vide.
- `SubmitDialog` : à l'ouverture, hors révision (`proposalNumber` absent), le champ prend la valeur pré-remplie. Le reste du panneau ne change pas : obligation, aide « Lue par les validateurs avec le diff. », message d'erreur si le champ est vide.
- Reprise d'un texte retouché : l'éditeur garde, pour la session, le dernier texte saisi et le texte généré qui lui a servi de base. À la réouverture, si le texte saisi diffère de sa base, il est repris tel quel ; sinon, le texte est régénéré depuis le document courant.
- Style guide, section 10.3 : une phrase décrit le pré-remplissage.

Exemple (déclinaison DE de la recette) :

```
L'Allemagne applique la TVA à 15 % et clôture ses mois sur le calendrier civil.

- n03 · déduction des taxes — TVA allemande à 15 %.
- n04 · Mois civil — Mois civil plutôt que fiscal pour le reporting local.
```

## Critères d'acceptation
1. Pour une déclinaison en surcharge, le champ s'ouvre avec la justification de la déclinaison suivie d'une ligne par surcharge, au format ci-dessus, et la soumission aboutit sans autre saisie ; la proposition porte exactement ce texte.
2. Pour une déclinaison from scratch, le champ contient la justification de la déclinaison seule.
3. Le texte est modifiable ; vidé, il bloque la soumission avec « Expliquer la modification aux validateurs. ».
4. Un texte retouché, panneau fermé puis rouvert, est repris tel quel. Un texte non retouché suit une surcharge modifiée entre deux ouvertures.
5. Pour un KPI, un concept ou une révision de proposition, le champ s'ouvre vide, comme avant.

## Tests
- Vitest : la fonction (surcharge, from scratch, sans libellé, justifications vides ou en double, documents non déclinaison) ; le panneau (pré-remplissage, retouche reprise, régénération, KPI vide, révision vide).
- Playwright (agent Claude distinct) : critères 1 à 5 par le vrai geste, scénarios S-0040-xx ; une version WebKit pour la retouche du texte.

## Dépendances
0013 (éditeur), 0006 (propositions) ; ADR 0088.

## Estimation
**S**.

## Mise en œuvre

**7 décembre 2026** — `app/src/editor/draftJustification.ts` assemble les justifications et déduplique les textes ; `SubmitDialog.tsx` initialise le champ et `screens/Editor.tsx` conserve le texte et sa base pendant la session. Les tests sont dans `draftJustification.test.ts`, `SubmitDialog.test.tsx` et `screens/Editor.test.tsx`. La section 10.3 du guide décrit le comportement. Les révisions gardent un champ vide ; aucune donnée supplémentaire n'est enregistrée dans le brouillon.
