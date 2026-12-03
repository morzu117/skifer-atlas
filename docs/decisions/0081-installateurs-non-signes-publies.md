# ADR 0081 — Installateurs publiés par le tag, signés ou non

Date : 2026-12-02 · Statut : **acceptée** · Remplace un point de l'ADR 0023

## Contexte

L'ADR 0023 faisait échouer le job `release` sur un tag `v*` sans certificat de signature. Les
certificats Apple et Windows n'existent toujours pas : les tags `v0.1.0` et `v0.2.0` ont donc
donné un run en échec et une release sans installateur. Le propriétaire veut recetter en
conditions réelles : ouvrir la release sur GitHub, télécharger l'installateur de son système,
installer, lancer, se connecter à ses sources. Pour la 0.2.0, les installateurs des artefacts
d'une pull request ont dû être joints à la main.

Autre manque constaté : l'app lit `ATLAS_GITHUB_CLIENT_ID` à la compilation (plan 0025,
ADR 0029), mais le workflow ne le lui passait pas. Les installateurs sortaient sans connexion
GitHub.

## Décision

- **Un tag publie.** Un job `publish`, seul à avoir `contents: write` et sans aucun secret de
  signature, joint les installateurs des trois plateformes à la release du tag, avec
  `SHA256SUMS.txt`. Il crée la release si elle n'existe pas.
- **Le nom dit la signature.** Un installateur non signé s'appelle
  `Skifer-Atlas_<version>_<système>_non-signe.<ext>` ; signé, sans ce suffixe.
- **Jamais de pré-version pour cette seule raison** (complément du 3 décembre 2026). Les 0.2.1 et
  0.2.2 avaient été publiées en pré-version parce que non signées : GitHub a continué d'afficher la
  0.2.0 comme « dernière version », et c'est son installateur, sans connexion GitHub, qui a été
  téléchargé pour la recette. Le suffixe du nom suffit à dire qu'un installateur n'est pas signé.
- **Sans certificat, le job n'échoue plus sur un tag** : il avertit. Dès que les secrets
  existent, la signature est faite et vérifiée comme le prévoit l'ADR 0023, sans autre changement.
- **macOS sans certificat : signature ad hoc** (`signingIdentity: "-"`). Elle ne passe pas
  Gatekeeper et ne remplace pas la notarisation.
- **Windows : NSIS et MSI.**
- **Client OAuth GitHub** : variable du dépôt `ATLAS_GITHUB_CLIENT_ID` (identifiant public),
  fixée à la compilation ; absente, le job avertit.

## Écarté

- Garder l'échec sur un tag : il interdit toute recette de l'application empaquetée tant que les
  certificats manquent, alors que c'est elle qui porte le serveur figé et le trousseau du système.
- Publier les installateurs non signés sous leur nom définitif : rien ne distinguerait plus un
  installateur d'essai d'un installateur diffusable.
- Un certificat auto-signé sous Windows : il n'évite pas SmartScreen et laisse croire à une
  signature.

## Conséquences

- Un installateur non signé est téléchargeable publiquement. Windows affiche SmartScreen ; macOS
  demande de lever la quarantaine (`xattr -cr`). Les notes de version doivent le dire.
- Le comportement de la signature ad hoc devant Gatekeeper n'a pas été éprouvé sur un Mac : seul
  le test de fumée de la CI lance l'app ainsi signée.
- Les certificats restent à obtenir (plan 0019, critère 1) : cette décision ne les remplace pas.
