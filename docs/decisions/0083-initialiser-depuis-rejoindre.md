# ADR 0083 — Initialiser depuis « Rejoindre un espace »

Date : 2026-12-03 · Statut : **acceptée**

## Contexte

Un dépôt existant peut devenir un espace Atlas sans avoir à écrire ses fichiers à la main.
Le propriétaire a décidé que l'initialisation depuis l'application doit être revue avant
son entrée dans la branche principale.

## Décision

Atlas propose les fichiers initiaux par une pull request, sans écrire directement sur la
branche principale. La branche est toujours `atlas/init` ; si une pull request ouverte
sur cette branche existe déjà, son lien est rendu pour reprendre le travail engagé.
Une branche existante sans pull request est laissée intacte et demande une intervention.
La présence d'un seul fichier Atlas suffit à refuser l'initialisation, même invalide.

Le compte de l'hébergeur devient référent. Le jeton du flux GitHub reste dans ce flux ;
aucun espace n'est inscrit au registre et aucun jeton n'est rangé au coffre avant l'adhésion.

## Conséquences

Après examen et fusion de la pull request sur GitHub, l'utilisateur rejoint l'espace par
son adresse. Une branche laissée après fermeture sans fusion doit être examinée avant une
nouvelle tentative.
