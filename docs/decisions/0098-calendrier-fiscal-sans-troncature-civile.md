# ADR 0098 — Un calendrier fiscal définit ses grains ; plus de troncature au calendrier civil

Date : 2026-12-14 · Statut : **acceptée** (décision du propriétaire, option A du plan 0047)

## Contexte

Plan 51 du moteur, point 51.1 ; plan 0047, point 2. Un nœud `temporal` `period` dont le grain
est plus fin que celui de son calendrier fiscal compile aujourd'hui en `DATE_TRUNC` civil dès que
les périodes fiscales sont alignées sur ce grain (`compile/builder.py`, `_period`). Les six KPI et
déclinaisons de la démo Nordis demandent `month` sur `fiscal-nordis`, calendrier à quatre
trimestres : leur `mois_fiscal` est un mois civil, par coïncidence et sans que rien le dise.
`atlas check` ne signale rien.

Le Plan 51 a arrêté le format de calendrier commun (décision D1) : celui du moteur, élargi de
`grain` et `value` par période, avec des grains déclarés, un fuseau, et des périodes sans trou ni
chevauchement **par grain**. Il est livré dans le moteur (51.5) mais pas encore publié : la
version épinglée par Atlas (`v4.2.0`) ne l'a pas.

## Options

1. **A** — Atlas adopte le format D1 ; `fiscal-nordis` déclare ses douze mois fiscaux.
2. **B** — La démo passe au trimestre : ses chiffres changent.
3. **C** — Refus seul : la démo ne compile plus jusqu'à décision.

## Décision

Option A.

- **Format.** Un calendrier qui porte la clé `grains` (liste non vide et sans doublon de `day`,
  `week`, `month`, `quarter`, `year`) est un calendrier « à grains déclarés » : `timezone`
  (fuseau IANA) est obligatoire ; chaque période porte `grain` (l'un des grains déclarés) et
  `value` ; par grain, les périodes sont contiguës (ni trou ni chevauchement) ; deux grains
  différents se chevauchent librement. Les noms de périodes sont uniques dans tout le
  calendrier (un filtre `calendar_period` désigne une période par son nom), les `value` uniques
  par grain. Sans `grains`, le format historique reste valide à l'identique : son grain unique se
  déduit de la durée des périodes, comme avant, et le chevauchement reste refusé.
- **Règle.** Un nœud `period` sur un calendrier autre que `civil` demande un grain que ce
  calendrier définit (déclaré, ou déduit pour un calendrier historique). `day` reste admis : il
  ne tronque rien. Sinon : `calendar_grain_unsupported`, avec le nœud et le grain manquant, à
  `atlas check` (calendriers de `calendars/` de l'espace) et à la compilation. La branche de
  troncature civile n'existe plus pour un calendrier fiscal ; elle reste celle du calendrier
  `civil`.
- **Compilation.** La jointure sur le calendrier ne lit que les périodes du grain du nœud
  (sinon un mois et son trimestre dupliqueraient chaque ligne). La valeur écrite reste la date de
  début de la période : pour la démo, les chiffres ne changent pas. Le contrôle de couverture
  porte sur les périodes de ce grain.
- **Démo.** `examples/espace-nordis/calendars/fiscal-nordis.yaml` passe au format D1 :
  `grains: [month, quarter]`, `timezone: Europe/Paris`, douze mois fiscaux (octobre 2025 à
  septembre 2026) et les quatre trimestres existants, `value` = date de début ISO de la période.
- **Moteur.** Atlas implémente ce format en attendant une version publiée du moteur qui porte
  51.5 ; il importera alors `skifer.semantic.calendar` plutôt que de maintenir une copie (D1 :
  un seul format, à terme un seul code).

## Précisions (14 décembre 2026, après l'arrêt de l'agent de dev)

- **Couverture d'un nœud `day` sur un calendrier fiscal** : la garde de couverture (ADR 0010)
  est conservée ; une date doit appartenir à une période de **chaque** grain que le calendrier
  définit. Pour un calendrier historique à un grain, c'est exactement la garde actuelle ; pour un
  calendrier à grains déclarés dont les grains couvrent des intervalles différents, la règle la
  plus stricte l'emporte. Pour un autre grain défini, la couverture porte sur les périodes de ce
  grain.
- **Clé de calendrier** : la règle actuelle d'Atlas sur la clé est inchangée dans ce point
  (`fiscal-nordis` reste valide). L'exigence D1 d'une clé identifiant SQL relève de l'export
  (51.6), avec la migration de la démo.
- **Fuseau** : un fuseau IANA, contrôlé comme celui des colonnes (`zoneinfo`).
- **`grains` présent mais vide ou nul** : refusé. Atlas est ici plus strict que le parseur du
  moteur, qui lit `grains: null` comme historique ; l'écart est à résoudre quand Atlas importera
  ce parseur.

## Conséquences

- Les six documents de la démo restent valides et rendent les mêmes chiffres ; leur SQL compilé
  change (jointure au lieu de `DATE_TRUNC`), les fichiers de référence sont régénérés.
- Un calendrier fiscal historique à un seul grain refuse désormais tout grain plus fin autre que
  `day`, même aligné : c'est le but. Les documents concernés sont listés dans la PR.

## Précision (16 décembre 2026)

Pour un grain déclaré, le nœud `period` écrit la `value` de la période dans la
dimension de temps (D1). Le moteur rapproche les périodes par cette valeur pour
le contrôle de complétude 51.9 C2. Les bornes inclusives `start` et `end`
servent à déterminer la période de la date source et à vérifier sa couverture.
Pour le grain d’un calendrier historique, la dimension conserve la date de début.
Le jour demandé à un calendrier sans grain journalier déclaré conserve la date source.
Dans la démo Nordis, chaque `value` est égale au début de la période.
