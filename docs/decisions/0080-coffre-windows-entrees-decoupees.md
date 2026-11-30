# ADR 0080 — Entrées découpées du coffre Windows

Date : 2026-11-30 · Statut : **acceptée**

## Contexte

Le Gestionnaire d'identification Windows limite une entrée à 2 560 octets en UTF-16. Mesures sur Windows 11 avec le trousseau réel :

| Entrée | Taille du JSON | Résultat |
|---|---:|---|
| token personnel Databricks | 276 | ok |
| GitHub | 414 | ok |
| OAuth Google courant | 627 | ok |
| OAuth Databricks réel (accès de 962 caractères et rafraîchissement) | 1 596 | échec |
| OAuth Google long | 1 477 | échec |
| session Snowflake (deux jetons de 700) | 1 634 | échec |
| plus grande entrée acceptée | ≈ 1 274 | |

L'exception Windows observée ne dérive pas de `KeyringError` et traversait le coffre sans traduction.

## Décision

Sur toutes les plateformes, le JSON ASCII de plus de 1 000 caractères est découpé en morceaux de 1 000 caractères au plus : cette limite laisse une marge sous 2 560 octets UTF-16. Le compte principal reste `<espace>/<point>` ou `<espace>/@github`. Les morceaux utilisent `<compte>:<indice>` : `:` est interdit dans les identifiants et distinct de `@github`. L'en-tête versionné contient le nombre de morceaux et une empreinte SHA-256. Un morceau manquant, modifié ou un en-tête provisoire rend l'entrée absente ; les anciennes entrées JSON restent lisibles.

Pour remplacer ou supprimer une entrée découpée, on écrit d'abord un en-tête provisoire avec le maximum des anciens et nouveaux nombres de morceaux. Puis on écrit les nouveaux morceaux et supprime les anciens excédentaires ; l'en-tête définitif (ou la valeur courte) est écrit en dernier. Une interruption ne peut donc pas exposer un mélange, et une opération ultérieure peut nettoyer les morceaux restants. La suppression retire ensuite l'en-tête. Un verrou sérialise les opérations dans le processus.

Les exceptions des backends deviennent `vault_unavailable`, sans message du backend ni secret ; à l'écriture, le message mentionne la taille comme cause possible. Un seul chemin sur tous les systèmes rend le comportement testable sans Windows et évite des formats différents selon la plateforme.

## Résultat et limites

Les tests utilisent un backend mémoire limité à 2 560 octets UTF-16, y compris pour un flux OAuth sans socket. Le trousseau Windows réel, le sidecar figé, la fenêtre native et les connecteurs restent à vérifier sur un poste Windows. Le verrou est local au processus : il ne coordonne pas plusieurs instances simultanées d'Atlas.
