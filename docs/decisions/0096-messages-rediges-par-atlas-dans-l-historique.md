# ADR 0096 — Messages rédigés par Atlas dans l’historique

Date : 2026-12-10 · Statut : **acceptée**

## Contexte

L’historique des comparaisons ne conserve que des agrégats. Les messages des moteurs peuvent contenir des valeurs de résultat et doivent rester génériques. Le refus Fabric d’une table située dans une autre base contient cependant une consigne utile avant tout envoi.

## Décision

Les messages restent génériques par défaut. Un code dédié peut conserver son message lorsque tous ses producteurs sont maîtrisés par Atlas et que le message ne contient que du texte rédigé par Atlas et des éléments de configuration ou du document, jamais de diagnostic du moteur ni de valeur de résultat. Les secrets restent masqués. Chaque nouveau code fait l’objet de cette vérification explicite.

Le code `table_outside_database` conserve ainsi la table déclarée, la base du point et la consigne de correction. Les erreurs `query_failed` et les codes pouvant transporter un diagnostic de plateforme restent génériques.
