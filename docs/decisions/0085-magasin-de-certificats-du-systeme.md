# ADR 0085 — Magasin de certificats du système

Date : 2026-12-04 · Statut : **acceptée**

## Contexte

Sur l'application macOS installée, le device flow GitHub échoue avant la connexion, tandis que la même opération fonctionne sous Windows. Les appels HTTPS utilisent les contextes par défaut de Python : Windows consulte son magasin de certificats, tandis que les chemins OpenSSL d'un Python figé sous macOS ou Linux peuvent désigner la machine de construction. Cette explication est probable mais le détail de l'erreur du Mac reste à confirmer.

## Décision

Les points d'entrée injectent `truststore` avant les imports applicatifs pour utiliser la vérification et le magasin du système. Les autorités d'un proxy d'entreprise installées dans le trousseau du poste sont ainsi prises en compte. Un certificat invérifiable produit `tls_verification_failed`, distinct d'un hôte injoignable. Si le magasin est indisponible, l'erreur le signale. La vérification ne doit jamais être désactivée.

Embarquer `certifi` est écarté : son jeu d'autorités ne connaît pas celles de l'entreprise et vieillit avec le binaire. Désactiver la vérification est exclu.

## Conséquences

Le selftest vérifie l'injection sans réseau et décrit la plateforme et le magasin. En CI de release, un test lance le binaire figé sur chaque architecture macOS et Windows avec la sonde HTTPS explicite vers GitHub, sans variables de certificats du runner. Les tests du faux Snowflake et les parcours HTTP locaux restent nécessaires pour vérifier leur compatibilité.
