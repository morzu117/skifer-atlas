# ADR 0092 — Une entité porte un nom lisible et un périmètre

Date : 2026-12-07 · Statut : **acceptée** (plan 0044)

## Contexte

Une entité n'était qu'un identifiant dans `atlas.yaml` (`entities: [nordis-fr, nordis-de]`). Deux besoins restaient ouverts depuis la recette réelle du 4 décembre 2026 :
- un **nom lisible** (« Nordis Allemagne » pour `nordis-de`), reporté par l'ADR 0089 ;
- un **périmètre** : dans un entrepôt unifié, les lignes qui appartiennent à l'entité, par exemple `entite = DE` (feature 4).

Les deux demandent de changer le format. Le propriétaire n'a pas d'avis sur leur ordre. La recommandation retenue est de les faire en un seul changement.

## Décision

- Une entrée de `entities` est **soit un identifiant** (forme actuelle, toujours valide), **soit un objet** :
  ```yaml
  entities:
    - nordis-fr
    - id: nordis-de
      label: Nordis Allemagne
      perimeter: [entite:equals:DE]
  ```
  `id` est obligatoire (format slug). `label` est facultatif : sans lui, on affiche l'identifiant. `perimeter` est facultatif, avec la grammaire des filtres Skifer déjà utilisée par le `perimeter` d'un scope (ADR 0012).
- La lecture normalise les deux formes. Atlas n'écrit la forme objet que pour une entité qui a un nom ou un périmètre. Une liste d'identifiants seuls reste à l'octet près (ADR 0089).
- **Périmètre en comparaison** : pour une déclinaison de l'entité E, le périmètre de E s'ajoute, en ET, à celui du scope choisi. Il s'applique aux **deux côtés** (canonique rebranché et déclinaison), sur les sources dont le `binding` rattache la colonne à l'attribut de concept, exactement comme le périmètre d'un scope. Un attribut introuvable donne l'erreur du scope (`scope_dimension_unavailable` ou `scope_invalid_perimeter`), qui nomme l'entité.
- **Nom lisible** : affiché partout où une entité est montrée à l'utilisateur (catalogue, fiche, éditeur, propositions, comparaison, connexions, administration). L'identifiant reste visible là où il sert de clé (YAML, identifiants de documents), conformément à la règle du style guide sur les identifiants stables.
- **Édition** : depuis l'Administration (section « Entités »), par la même proposition de gouvernance que l'ajout (ADR 0089). On saisit le nom et le périmètre d'une entité nouvelle ou existante. L'identifiant ne se renomme pas.

## Conséquences

- La comparaison d'une entité dans un entrepôt unifié ne lit plus que ses lignes. Les cellules des autres entités disparaissent, et les écarts propres aux données de l'entité ressortent.
- Les espaces existants ne changent pas tant qu'aucun nom ni périmètre n'est déclaré.
- Renommer l'identifiant ou retirer une entité reste à shaper (feature 2).
