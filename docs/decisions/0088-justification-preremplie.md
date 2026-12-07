# ADR 0088 — Justification de soumission pré-remplie

Date : 2026-12-07 · Statut : **acceptée** (plan 0040)

## Contexte

Pendant la recette réelle du 4 décembre 2026, une déclinaison en surcharge a demandé trois fois la même explication : la justification de la déclinaison (panneau du document), une justification par surcharge (`overrides[].justification`, exigée par le brief § 4), puis la justification de la proposition, saisie dans un champ vide à la soumission. L'Administration montre qu'on peut s'en passer : le serveur y rédige lui-même la justification (ADR 0021).

## Décision

- À l'ouverture du panneau « Soumettre la proposition », le champ « Justification » d'une **déclinaison** est pré-rempli à partir de ce que le document porte déjà :
  - la justification de la déclinaison ;
  - puis, s'il y a des surcharges, une ligne par surcharge : `- <nœud> · <libellé> — <justification>`. Le libellé vient du nœud de remplacement s'il en a un ; sans libellé, la ligne commence directement par le nœud.
- C'est une **concaténation**, sans rédaction ni service externe : le résultat est déterministe. Les justifications vides sont omises, et un texte identique à une ligne précédente n'est pas répété.
- Le champ reste **modifiable** et la justification reste **obligatoire** : un champ vidé bloque la soumission comme avant.
- **Texte retouché.** Si l'utilisateur modifie le texte pré-rempli puis ferme le panneau, sa version est reprise à la réouverture, tant que l'éditeur reste ouvert. Un texte non retouché est régénéré à chaque ouverture, pour suivre les surcharges modifiées entre-temps.
- **Non concernés** : un KPI ou un concept, qui n'ont pas de justification dans leur document (le champ reste vide), et l'envoi d'une révision de proposition, dont le message décrit la révision elle-même (le champ reste vide et facultatif).
- La justification par surcharge reste obligatoire (brief § 4). Ce choix ne change pas le format.

## Conséquences

- Pour une déclinaison, soumettre ne demande plus de ressaisie. Les validateurs lisent les mêmes explications qu'avant, regroupées.
- Le texte n'est pas enregistré dans le brouillon : fermer l'éditeur perd une retouche non soumise, comme aujourd'hui.
