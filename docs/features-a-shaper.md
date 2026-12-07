# Features à shaper

Liste des besoins repérés à l'usage, avant shaping. Une fois une feature shapée, elle reçoit un plan dans `docs/plans/` (et un ADR dans `docs/decisions/` si elle tranche quelque chose), puis sort de cette liste avec le numéro de son plan.

Pour chaque entrée : le problème constaté, l'état actuel, et les questions à trancher au shaping.

## 1. Retirer un espace de travail

Shapée le 5 décembre 2026 : plan 0039, ADR 0087.

## 2. Gérer les entités d'un espace

Ajout d'une entité shapé le 7 décembre 2026 : plan 0041, ADR 0089. Restent à shaper :

1. **Renommer ou retirer une entité**, avec ce que deviennent ses déclinaisons, ses membres et ses points d'accès.
2. **Nom lisible d'une entité** (« Nordis Allemagne » pour `nordis-de`) : changement du format d'`atlas.yaml` et des écrans qui affichent une entité.

## 3. Moins de justifications à ressaisir

Shapée le 7 décembre 2026 : plan 0040, ADR 0088.

## 4. Entrepôt unifié : une connexion pour plusieurs entités, et le filtre de chaque entité

Décisions du 7 décembre 2026 :

1. Un point d'accès sans entité (« Groupe ») sert toutes les entités, et le point propre à une entité passe avant lui : plan 0042, ADR 0090.
2. Modifier (et retirer) un point d'accès depuis l'écran Connexions : plan 0043, ADR 0091.
3. Le périmètre d'une entité et son nom lisible arrivent ensemble, en un seul changement du format d'`atlas.yaml` : une entité devient un objet `{id, label, perimeter}`, avec compatibilité pour les listes actuelles. Le propriétaire n'a pas d'avis ; c'est la recommandation qui est retenue. Le plan est à écrire.
