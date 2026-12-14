# Étape 1 — Premier export : un vrai KPI sort d'Atlas, Skifer le valide

| | |
|---|---|
| **Projets concernés** | Atlas (l'essentiel) et Skifer |
| **Dépend de** | Rien de bloquant. L'étape 0 (A0.2) aide, mais la validation peut tourner dans un environnement de CI séparé qui installe le moteur 4.2 |
| **Taille** | M |
| **Statut** | Proposé le 8 décembre 2026, non shapé |
| **Origine** | Idéation en binôme, rang 1 de la liste convergée |
| **Contre-revue** | Codex (`gpt-6.2-astra`), 8 décembre 2026 : corrections intégrées |

## Objectif

Atlas écrit, pour un KPI fusionné, les fichiers que le contrat du moteur attend. Un projet Skifer vide les lit, crée lui-même la vue et retrouve les valeurs attendues. Atlas ne crée rien sur une plateforme : il écrit des fichiers dans un dossier.

## Constats

- **Le contrat est écrit côté moteur** (`skifer: docs/integrations/atlas/README.md`, plan 46.5) : graphe Atlas, vue SQL nommée, modèle sémantique, pipeline de pont. Rien ne les produit côté Atlas.
- **La fixture du moteur est reconstruite à la main**, à partir du `revenu-net` des tests d'Atlas (cinq nœuds). Celui de l'espace Nordis (`examples/espace-nordis/kpis/revenu-net.yaml`) en a sept, dont une jointure sur la date comptable, sous le même identifiant et la même version 4. Le test du moteur peut rester vert alors qu'un export perdrait cette jointure.
- **Le document ne suffit pas à compiler.** La compilation de Nordis lit aussi la bibliothèque de concepts et le calendrier (`compile_document`, `core/src/skifer_atlas/compile/builder.py`). Pour exporter un KPI fusionné, les trois doivent être lus à la même révision Git.
- **Le moteur lit une arborescence précise** (`skifer: src/skifer/semantic/semantic.py`) : il ne découvre un modèle que par une entrée de `models/semantic_catalog.yaml`, et cherche un calendrier sous `models/calendars/<clé>.yaml`, dont la clé interne doit être celle du nom de fichier.
- **Le moteur refuse une clé de calendrier qui contient un tiret** (`skifer: src/skifer/semantic/calendar.py`). `fiscal-nordis` est refusé tel quel.
- **`non_additive` n'est pas la valeur la plus sûre.** Le planner la refuse à travers une jointure, mais l'accepte sur le modèle seul, même à un grain plus grossier (`skifer: src/skifer/semantic/planner.py`, ligne 382), et le résolveur applique alors le type de la métrique, par exemple `SUM`. Un total faux peut passer.
- **Un `SELECT` n'est pas une vue.** Le pont lit une relation nommée. La fixture fonctionne parce que son fichier contient `CREATE VIEW` et que le test l'exécute.
- **Atlas porte une version entière** (`version: 4`), le moteur une chaîne SemVer (`1.0.0` dans la fixture).

## Ce qu'il faut faire dans Atlas

### A1.1 — Une commande d'export

Une commande, par exemple `atlas export <kpi> --to <dossier> --dialect <dialecte>`, qui lit le KPI, les concepts et le calendrier à la révision fusionnée, et écrit :

```
<dossier>/
  views/<kpi>.sql                  le SELECT compilé du graphe
  models/<kpi>.yaml                le modèle sémantique
  models/semantic_catalog.yaml     l'entrée de découverte du modèle
  models/calendars/<clé>.yaml      le calendrier versionné
  bridge.yaml                      le pipeline de pont
```

Le fichier SQL est propre à un dialecte. Ce n'est pas l'artefact portable du chantier : celui-là arrive à l'étape 5. Pas de bouton dans l'application ici ; il demanderait une maquette.

### A1.2 — La déclaration minimale de réagrégation

L'export exige que chaque mesure de sortie déclare si elle se somme. La première version n'exporte qu'une mesure déclarée `additive` ; sans déclaration, ou avec une autre valeur, l'export est refusé. Le champ entre dans le document du KPI, avec une migration de `schema_version` (ADR 0003). Sa saisie à l'écran et les autres cas sont à l'étape 2.

### A1.3 — Règles de génération

- **Nœud de sortie.** Seul un graphe dont la sortie est un `aggregate` est exporté. Tout autre cas est refusé, avec le nœud en cause.
- **Modèle.** Les dimensions sont les colonnes de `group_by`, les métriques sont les alias de `measures`. Une métrique lit sa colonne (`sql: revenu_net`, jamais `SUM(revenu_net)`).
- **Calendrier.** La clé est convertie : le tiret devient un tiret bas. Les identifiants d'Atlas n'admettent pas le tiret bas, la conversion est sans collision. Le nom de fichier, la clé interne et la référence du modèle portent la même valeur. Une clé qui commence par un chiffre est refusée. Le calendrier `civil` n'a pas de fichier dans Atlas : le modèle ne déclare alors aucun calendrier.
- **Provenance.** Le champ `metadata` du modèle reçoit la révision Git de l'espace, l'identifiant et la version du KPI, la clé d'origine et la version du calendrier, les jointures dont le contrôle de cardinalité est contourné.
- **Déterminisme.** La même révision donne des fichiers identiques à l'octet près.

### A1.4 — La recette en CI

Un test part d'un projet Skifer vide, y dépose l'export du `revenu-net` de Nordis, crée la vue nommée sur DuckDB à partir du SELECT, puis :

- appelle `skifer semantic validate --schema` sur les modèles ;
- vérifie la projection du pont contre les colonnes réelles de la vue et les membres du modèle (`--schema` seul ne le fait pas) ;
- compare le résultat à des valeurs **écrites à la main**, indépendantes du générateur. Le jeu contient une facture dont la date comptable tombe dans un autre mois que sa date de facture.

Créer la vue et résoudre les sources physiques (`gold.finance.*`) est le travail du test, c'est-à-dire de celui qui exécute. Ce n'est pas une fonction d'Atlas.

## Ce qu'il faut faire dans Skifer

### S1.1 — Ajouter la sortie réelle au contrat, sans retirer le témoin

Le témoin synthétique reste tel quel : ses valeurs (395, 215 et 180, effectifs 26 et 30) dépendent d'un référentiel d'entités et de snapshots d'effectif que l'export d'un seul KPI ne produit pas. Ajouter à côté la sortie réelle de Nordis, avec ses propres valeurs écrites à la main et la jointure sur la date comptable.

### S1.2 — Lire l'export depuis un projet vide

Le moteur découvre le modèle par le catalogue exporté et charge le calendrier exporté, sans fichier ajouté à la main.

## Décisions à prendre

1. **Version du produit publié.** Recommandation : `data_product.version` vaut `<version Atlas>.0.0`, et la version entière du KPI reste lisible dans `metadata`. L'autre voie est une SemVer gérée à part, qui demande une saisie de plus.
2. **Où vivent les fichiers exportés.** Recommandation : hors du dépôt de l'espace, dans le dossier donné à la commande.
3. **Où le référent déclare la réagrégation** dans le document. Recommandation : à côté de chaque mesure du nœud de sortie, pour que le diff d'une proposition le montre.

## Terminé quand

- `atlas export` produit l'arborescence pour le `revenu-net` de Nordis, deux fois de suite à l'identique.
- Un projet Skifer vide découvre le modèle, charge le calendrier, lit la vue et retrouve les valeurs écrites à la main.
- Un KPI sans déclaration de réagrégation, ou dont la sortie n'est pas un `aggregate`, est refusé avec le motif.

## Dehors

- Créer la vue ou une table sur une plateforme.
- Le périmètre d'entité, la saisie à l'écran, les mesures non sommables : étape 2.
- Les graphes non agrégés, les déclinaisons, les concepts sans graphe.

## Risques

- Confondre export validé et publication certifiée. Le texte de la commande et la page d'intégration doivent le dire.
- Le pont de référence du moteur déclare un `sink` Delta avec destination, que la publication par connecteur refuse sur la branche du plan 49. À relire quand ce plan sera fusionné.
