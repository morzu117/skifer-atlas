# Mesurer le gabarit sur des pages privées

Depuis la racine du dépôt, avec Python ≥ 3.11 et PyYAML déjà installés, lancer la mesure dans un terminal local. Le script peut aussi être copié seul auprès d'un ancien checkout.

```sh
python scripts/mesure_gabarit.py /chemin/prive/pages > tableau.md
```

Donner tous les dossiers du corpus dans le même appel pour retrouver les canoniques des variantes et les mesures des KPI référencés. Le parcours récursif lit les fichiers YAML sans suivre les liens symboliques. Il ne contacte aucun service. Renvoyer **uniquement le contenu de `tableau.md`**, avec les versions et les dénominateurs. Garder les résultats du corpus privé hors du dépôt.

| Option | Usage |
|---|---|
| `--target fabric` | Imposer une plateforme pour tout le corpus. Par défaut, chaque document peut avoir sa propre cible si ses sources directes atteignables partagent une plateforme. |
| `--format json` | Obtenir les mêmes effectifs pour un traitement local. |
| `--details` | Voir le chemin, le verdict et les causes de chaque document lu. Réserver cette sortie au diagnostic local. |

## Lire le tableau

« Lus » compte les KPI, concepts et variantes mesurés. Les autres fichiers ou graphes inexploitables sont ignorés. Les erreurs de lecture ou de décodage YAML sont comptées dans « Illisibles ». Les nœuds sans chemin vers la sortie sont dénombrés à part. La colonne « Variante sans canonique » décrit seulement ses remplacements. Pour connaître le verdict du document complet, relancer avec le canonique.

Un document hors gabarit compte une fois dans chacune de ses causes, et exactement une fois parmi les combinaisons. La somme des combinaisons donne donc le nombre de documents hors gabarit dans la colonne.

La mesure décrit les constructions du chemin `pipeline` élargi par 51.12. Elle ne lance aucun export et ne vérifie ni les données ni la certification sur une cible. Le départage doit être déclaré dans l'ordre Atlas (par exemple date puis identifiant). Pour un rang fenêtré, le motif reconnu est un `ROW_NUMBER` partitionné, suivi directement d'une sélection de la ligne k par égalité.

La lecture des expressions est conservatrice et identique avec ou sans SQLGlot. Une expression agrégée doit utiliser des mesures identifiables dans les graphes fournis. Une formule dont une composante référencée manque, ou dont l'écriture n'a pas de traduction reconnue, compte dans « Expression hors catalogue ». Les conditions écrites en SQL libre comptent dans leur propre cause, sauf l'égalité reconnue pour la sélection du rang.

Deux biais du corpus réel influencent la lecture des effectifs. Les fenêtres, rangs et `CASE` sont surreprésentés. Les transformations procédurales déjà matérialisées en tables restent invisibles en amont des sources. Pour compter séparément les trois mécanismes de dépendance à un rang, utiliser la [mesure du plan 0048](../plans/0048-mesure-rang-k.md).
