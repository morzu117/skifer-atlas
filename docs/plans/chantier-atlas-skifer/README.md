# Chantier Atlas ↔ Skifer — vue d'ensemble

> **Remplacé le 9 décembre 2026 par le plan 51 du moteur** (`skifer/docs/roadmap/51_atlas_liaison_plan.md`, décisions D1 à D9 arbitrées). Ce dossier est le brouillon de la veille, gardé pour mémoire : ne pas le reprendre. Il contredit le plan 51 sur un point, les compilateurs (D7 : geler le compilateur d'Atlas et faire passer les nouvelles cibles par le moteur).

Statut : proposé le 8 décembre 2026, non shapé. Aucun code n'est écrit.

Ce dossier décrit le chantier qui fait travailler ensemble **Skifer Atlas** (ce dépôt) et le **moteur Skifer** (`../skifer`). Il contient un plan par étape. Chaque plan dit quel projet est concerné et ce qu'il faut y faire. Ce sont des plans d'étape, pas encore des plans de développement : au shaping, chaque étape devient un ou plusieurs plans numérotés, dans `docs/plans/` pour Atlas et dans `docs/roadmap/` pour le moteur.

## L'idée

**Atlas définit, Skifer fabrique partout.** Atlas dit ce qu'un KPI veut dire et l'arbitre entre humains. Skifer construit, sert et certifie les données, avec les mêmes fichiers sur toutes les plateformes ; seul le paramètre de provider change.

## Les étapes

| Étape | Plan | Projet | Résultat | Dépend de | Taille |
|---|---|---|---|---|---|
| 0 | [Remise d'aplomb](etape-0-remise-d-aplomb.md) | Atlas et Skifer | Défauts corrigés, Atlas sur un moteur récent | — | S |
| 1 | [Premier export](etape-1-premier-export.md) | Atlas surtout, Skifer | Un vrai KPI sort d'Atlas en fichiers, un projet Skifer vide le lit | Rien de bloquant | M |
| 2 | [Périmètre et réagrégation](etape-2-perimetre-et-reagregation.md) | Atlas | L'export dit quelles lignes et quelles sommes sont permises | 1 | M |
| 3 | [Calendrier fiscal interprété](etape-3-calendrier-fiscal-interprete.md) | Skifer surtout, Atlas | Le moteur rattache une date à sa période fiscale | Rien pour démarrer ; 1 pour la recette | M |
| 4 | [Rules portables](etape-4-rules-portables.md) | Skifer | Les rules de calcul s'écrivent en YAML | Plan 50 du moteur (strict, `calc:`) | M, puis L |
| 5 | [Mode construction](etape-5-mode-construction.md) | Atlas surtout, Skifer | Atlas émet un pipeline YAML strict, sans Python | Premier cas : plan 50 (strict, `calc:`). Ensuite : 3 et le précontrôle du plan 49 | L |
| 6 | [Publication et contrôle](etape-6-publication-et-controle.md) | Un projet Skifer, puis Atlas | Une table réelle, comparée à la définition | La vue : 1. La recette : 5 | L |

Les étapes 0 à 2 ne créent rien sur une plateforme. Les étapes 3 et 4 peuvent avancer en parallèle de 1 et 2. Une dépendance porte souvent sur la recette intégrée, pas sur le démarrage : chaque plan le précise.

## Décisions du propriétaire (8 décembre 2026)

1. **Atlas ne crée rien de physique.** Il définit. Aucune vue, aucune table, aucune écriture sur une plateforme ne part d'Atlas.
2. **Le calendrier fiscal se définit dans Atlas**, selon les spécificités du marché local. **Skifer l'interprète** (il convertit une date civile en période fiscale) mais ne le définit jamais.
3. **Skifer est agnostique.** Les YAML, les rules et les notebooks sont les mêmes sur toutes les plateformes ; seul le paramètre de provider change. Il n'y a donc pas de génération par plateforme à concevoir.
4. **Le sens d'un KPI s'arbitre dans Atlas.** Le moteur valide et refuse ce qu'il ne peut pas prouver ; il n'offre aucune surcharge du sens (ADR 0001 du moteur, point 5, du 23 novembre 2026).

Sans avis pour l'instant, donc ouverts : qui a le droit de lire une sortie Groupe (étapes 2 et 6) ; quels cas concrets existent déjà pour les candidates, les formules divergentes et l'usage (étape 6).

## État des deux projets au 8 décembre 2026

- **Atlas** : `main` en 0.2.7. Il dépend du moteur épinglé sur `v4.0.0` (`core/pyproject.toml`) et n'en importe que deux modules : `skifer.core.op_catalog` et `skifer.analyzer.frontends`.
- **Moteur** : `main` après les plans 46, 47 et 48 (multi-plateforme, découpe en distributions, Fabric).
- **Plan 49 du moteur** (agnostique de la plateforme), branche `feat/plan49-m1` : les correctifs 49.0 à 49.2, le précontrôle 49.5 et un connecteur de SQL warehouse testé hors ligne ont du code. Son premier jalon demande encore une qualification sur un warehouse réel.
- **Plan 50 du moteur** (écriture sans SQL), branche `feat/plan50-j2b` : le mode strict, `calc:` et `bool:` sont présents. La façade de notebook unique (50.8) et le kit de projet (50.9) restent à venir.
- **Le contrat existe côté moteur** (plan 46.5) : graphe Atlas, puis vue SQL nommée, puis modèle sémantique, puis publication certifiée. Le générateur côté Atlas n'existe pas : c'est l'étape 1.

## D'où viennent ces plans

Une passe d'idéation en binôme le 8 décembre 2026 : une proposition de Claude et une de Codex (`gpt-6.2-astra`, lecture seule) écrites sans se voir, puis une contre-revue croisée. Les étapes 0, 1, 2 et 6 en sortent. Les étapes 3, 4 et 5 et l'ordre d'ensemble ont été ajoutés ensuite par Claude, à partir des décisions du propriétaire. Les huit fichiers ont reçu une contre-revue factuelle de Codex le même jour ; ses corrections sont intégrées, et les plus lourdes ont été revérifiées dans les dépôts.

## Ce qu'il ne faut pas faire

- **Fusionner les deux compilateurs SQL**, ou remonter le bloc `graph:` dans le moteur. Les entrées diffèrent : un graphe libre à dix types de nœuds côté Atlas, un gabarit fixe côté moteur. La vue nommée permet déjà au moteur de consommer le résultat.
- **Remplacer les connecteurs d'Atlas par ceux du moteur.** Atlas possède l'authentification interactive, le coffre et l'annulation, et il doit détecter puis refuser toute troncature : il demande une ligne de plus que sa limite et refuse le dépassement. Le contrat du moteur rend un nombre borné de lignes sans cette obligation.
- **Tenir une validation verte ou un écart nul pour un certificat.** La certification engage la table réellement promue, ses dépendances et les contrôles de son run.
- **Créer un service central** entre les deux projets. Les propositions Git, les fichiers exportés et les rapports locaux suffisent.
