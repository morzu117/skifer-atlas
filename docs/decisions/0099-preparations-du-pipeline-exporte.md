# ADR 0099 — Conserver le grain des branches dans des préparations Skifer

Date du 21 décembre 2026. Décision technique du plan 0053.

## Contexte

La marge brute Nordis joint le revenu mensuel au coût déjà agrégé par mois et par entité. Joindre les lignes de coût au revenu avant de les regrouper répéterait le revenu. Le YAML strict du moteur exécute ses jointures avant son agrégation. Sa recette des quatre KPI publie donc les agrégats de coûts et de commandes avant la jointure.

## Décision

Lorsqu’une opération doit précéder une jointure et ne peut pas être exprimée dans la projection ou les filtres de sa table, Atlas livre le pipeline de préparation avec le pipeline principal. Chaque préparation a le rôle v1 `pipeline`, un fichier à la racine de l’export et un SHA-256 dans le manifeste. Le nom du fichier sans extension désigne la table à publier dans le schéma de destination. Les entrées `tables` donnent les dépendances entre préparations.

Le projet consommateur publie ces préparations dans l’ordre des dépendances. Pour une référence à un produit Atlas, la table porte en outre le `depends_on` vérifié par le registre du moteur, avec l’identifiant du produit référencé et sa version.

## Conséquences

La jointure de Marge brute garde sa cardinalité un-à-un et sa vérification obligatoire sur les deux clés. Atlas peut livrer le calcul complet avec le contrat v1 existant. Les opérateurs du projet consommateur doivent rafraîchir les tables de préparation pour la publication concernée. L’empreinte d’un fichier de préparation identifie sa définition. Le contenu de la table physique dépend de l’exécution du projet.
