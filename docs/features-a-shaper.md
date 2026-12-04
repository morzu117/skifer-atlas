# Features à shaper

Liste des besoins repérés à l'usage, avant shaping. Une fois une feature shapée, elle reçoit un plan dans `docs/plans/` (et un ADR dans `docs/decisions/` si elle tranche quelque chose), puis sort de cette liste avec le numéro de son plan.

Pour chaque entrée : le problème constaté, l'état actuel, et les questions à trancher au shaping.

## 1. Retirer un espace de travail

**Problème.** Depuis l'accueil « Vos espaces de travail », on ne peut pas retirer un espace créé pour essai (ex. « test databricks », 0 entité, 0 domaine). La liste ne fait que s'allonger.

**État actuel.** Impossible, par construction : l'ADR 0039 pose qu'« Atlas ne retire pas d'espace ». Il n'existe ni route `DELETE /api/workspaces/{ws}`, ni action à l'écran. Un espace laisse sur le poste :

- son entrée dans le registre `workspaces.yaml` ;
- son dossier `workspaces/<id>/` (clone Git, base DuckDB, `repo.lock`) ;
- ses entrées au coffre : tokens des points d'accès, brouillons de connexion, jeton GitHub (`<espace>/…`) ;
- l'index local des brouillons et les logins Snowflake locaux.

**Décidé (4 décembre 2026).**

- **Retrait local seulement.** L'espace disparaît de ce poste : entrée du registre, dossier `workspaces/<id>/`, index locaux. Le dépôt distant n'est pas touché (Atlas n'écrit jamais de suppression sur l'hébergeur, plan 0034) ; l'espace reste rejoignable par « Rejoindre un espace ».
- **Avertissement des commits non poussés** avant le retrait : ce travail serait perdu.
- **Confirmation** explicite avant d'agir.
- **Suppression des codes et clefs associés** : toutes les entrées `<espace>/…` du coffre (tokens des points d'accès, brouillons de connexion, jeton GitHub) et les logins locaux.

**Reste à trancher.**

1. **Forme de la confirmation.** Recommandation : taper le nom de l'espace, comme pour les suppressions sensibles des hébergeurs Git ; un simple « Retirer » suffit-il quand rien n'est perdu ?
2. **Autres pertes à signaler.** Recommandation : en plus des commits non poussés, signaler les brouillons non soumis de l'éditeur et le cas de l'espace jamais rattaché (le clone local est alors le seul exemplaire, tout son historique est perdu).
3. **Révocation côté plateforme.** Les tokens sont effacés du coffre ; faut-il aussi les révoquer chez Databricks quand c'est possible (comme le fait déjà la révocation d'une connexion) ? Recommandation : oui, au mieux, sans bloquer le retrait si la plateforme ne répond pas.
4. **Emplacement du geste.** Recommandation : menu « … » sur la carte de l'accueil, entrée « Retirer de ce poste ». Il faut une maquette dans `docs/design/screens/`.
5. **Démo.** L'espace « Nordis France — démonstration Skifer » se retire comme les autres ; peut-on le réinstaller ensuite ?

**Points techniques (sans décision utilisateur).** Droits : tout utilisateur retire pour lui-même, le rôle n'entre pas en jeu. Concurrence : prendre le verrou du registre et celui du clone (ADR 0039) ; une synchronisation en cours fait attendre ou refuser le retrait.

**Impacts connus.** Revenir sur la phrase de l'ADR 0039 par un nouvel ADR ; adapter la fixture d'isolation des tests (`app/e2e/isolation.ts`), qui retire aujourd'hui les espaces à la main.

## 2. Gérer les entités d'un espace

**Problème.** Une fois l'espace créé, on ne peut plus ajouter d'entité depuis l'application (ex. ajouter `nordis-de` à « Nordis France — démonstration Skifer »).

**État actuel.** Les entités sont la liste `entities` d'`atlas.yaml`, à la racine du dépôt de l'espace. Elles ne se saisissent qu'au moment de la création (champ « Entités » du formulaire, séparées par des virgules) ou par `--entity` en ligne de commande. Aucun écran ne les modifie ensuite : l'Administration (style guide, section Administration) n'a pas de section Entités, et le formulaire d'un membre ne propose que « Groupe » et les entités existantes. Elles servent à :

- la déclinaison d'un KPI : l'éditeur refuse une entité absente d'`atlas.yaml` (`invalid_entity`) ;
- l'entité d'un membre, dans l'Administration ;
- les filtres de la file des propositions et la comparaison.

**Contournement d'ici là.** Modifier `entities` dans `atlas.yaml` sur le dépôt distant, puis cliquer sur « Synchroniser » : la synchronisation relit `atlas.yaml` et met l'espace à jour. Ce changement ne passe par aucune revue.

**Questions à trancher.**

1. **Gestes.** Ajouter seulement, ou aussi renommer et retirer ? Retirer une entité qui a des déclinaisons, des membres ou des points d'accès pose la question de ce qu'ils deviennent.
2. **Revue.** Une modification de la liste des entités passe-t-elle par une proposition comme le reste de la gouvernance, ou le référent d'annuaire l'écrit-il directement ?
3. **Emplacement.** Nouvelle section « Entités » de l'Administration, à ajouter au style guide et aux maquettes.
4. **Forme d'une entité.** Un simple identifiant (`nordis-fr`), ou aussi un libellé lisible (« Nordis France ») ?

## 3. Moins de justifications à ressaisir

**Problème.** Une déclinaison en surcharge demande jusqu'à trois niveaux de justification : celle de la déclinaison (panneau du document), celle de chaque surcharge (`overrides[].justification`, vue YAML), puis celle de la proposition à la soumission. Le champ de soumission arrive vide, alors que tout est déjà écrit. Exemple : « l'Allemagne applique la TVA à 15 % et clôture ses mois sur le calendrier civil », « TVA allemande à 15 % », « Mois civil plutôt que fiscal pour le reporting local », puis un champ vide.

**État actuel.** Le brief exige une justification par surcharge (§ 4) et une justification obligatoire pour une déclinaison (§ 4, from scratch). La justification de la proposition est celle que les validateurs lisent avec le diff (style guide, Propositions). Il existe un précédent : l'Administration ne demande aucune justification, le serveur la rédige à partir de la liste des modifications (ADR 0021).

**Piste.** Pré-remplir le champ « Justification » de la soumission avec ce qui est déjà saisi, en restant modifiable : la justification de la déclinaison, suivie d'une ligne par surcharge (`n03 — TVA allemande à 15 %.`). Pour une nouvelle version de KPI ou de concept sans justification préalable, le champ reste vide.

**Questions à trancher.**

1. **Pré-remplir ou supprimer.** Pré-remplir le champ, modifiable (recommandé) ; ou le retirer quand le document porte déjà ses justifications, comme dans l'Administration ?
2. **Forme du résumé.** Concaténation simple (justification de la déclinaison, puis une ligne par surcharge), ou résumé rédigé ? Recommandation : concaténation, déterministe et sans service externe.
3. **Justification par surcharge.** Reste-t-elle obligatoire (brief § 4), ou devient-elle facultative quand la justification de la déclinaison couvre tout ?
4. **Saisie des surcharges.** Faut-il pouvoir saisir la justification d'une surcharge dans le panneau du nœud, et pas seulement en YAML ?
5. **Reprise d'un brouillon.** Si l'utilisateur a modifié le texte pré-rempli puis change une surcharge, faut-il régénérer le texte ou garder sa version ?

## 4. Entrepôt unifié : une connexion pour plusieurs entités, et le filtre de chaque entité

**Problème.** Dans un entrepôt unifié, toutes les entités lisent la même table (`gold.finance.fact_facturation`, colonne `entite`). Pour comparer `nordis-de`, il faut aujourd'hui redéclarer le même point d'accès Databricks (même hôte, entrepôt, schéma) avec `entity: nordis-de`, et s'y reconnecter. Rien ne dit non plus quelles lignes appartiennent à nordis-de.

**État actuel.**
- Un point d'accès porte une seule entité (`access_points.yaml`). La comparaison choisit le point d'accès par entité et par plateforme (`compare/service.py::choose`) : `no_access_point` s'il n'y en a pas, `ambiguous_access_point` s'il y en a plusieurs.
- Le token OAuth est rangé au coffre par point d'accès : un second point d'accès demande une seconde connexion.
- Le filtrage existe, mais il appartient au scope et non à l'entité. Un scope déclaré avec le KPI peut porter un `perimeter` (`entite:in:DE`), appliqué aux deux côtés de la comparaison par le `binding` des sources (`compile/scope.py`). Il vaut pour toutes les déclinaisons cochées, et l'écran de lancement ne permet pas de le saisir.
- Sans périmètre, la déclinaison DE est calculée sur toutes les lignes. Ce n'est pas faux : la comparaison mesure l'écart de logique entre le canonique et la déclinaison, sur les mêmes lignes des deux côtés, et non les chiffres réels de l'entité. Les cellules `entite = FR` de la comparaison DE mesurent le même écart de règle, appliqué à d'autres lignes.

**Priorité.** La connexion partagée est le vrai irritant : redéclarer et reconnecter le même entrepôt pour chaque entité. Le périmètre d'entité est secondaire. Il réduirait le volume lu et rendrait les cellules lisibles comme les chiffres de l'entité. Il ferait aussi ressortir les écarts qui ne se voient que sur les données de l'entité (valeurs nulles, statuts propres à DE).

**Piste.** Ne pas mettre le filtre dans la déclinaison : il apparaîtrait comme un écart de logique, alors que c'est un périmètre. Le déclarer une fois, sur l'entité :
- un point d'accès peut servir plusieurs entités (liste `entities`, ou `groupe` pour toutes), avec une seule connexion ;
- chaque entité déclare son périmètre : une condition sur un attribut de concept, par exemple `nordis-de → entite:equals:DE`. La comparaison l'applique automatiquement, des deux côtés, à cette entité seulement.

**Questions à trancher.**
1. **Où vit le périmètre d'entité ?** Dans `atlas.yaml` (avec la liste des entités, feature 2), ou dans `access_points.yaml` (lié au point d'accès) ? Recommandation : `atlas.yaml`. Le périmètre décrit l'entité et ne change pas avec la plateforme.
2. **Entité sans périmètre.** Dans un entrepôt propre à l'entité (une base par filiale), pas de filtre. Le périmètre est donc facultatif.
3. **Cumul avec le scope.** Le périmètre d'entité s'ajoute-t-il (ET) au `perimeter` du scope choisi au lancement ? Recommandation : oui.
4. **Sécurité de l'entrepôt.** Si l'entrepôt applique déjà des filtres de lignes par utilisateur (row filters Unity Catalog), le périmètre d'Atlas fait doublon sans gêner. Faut-il le signaler ?
5. **Point d'accès partagé.** Une liste d'entités, ou une entité facultative qui veut dire « toutes » ? Et que devient `ambiguous_access_point` ?
