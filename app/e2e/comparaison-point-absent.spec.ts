import { expect, type Locator, type Page } from "@playwright/test";
import { seriousViolations } from "./demo";
import { AUTH_API, isolatedDemo, python, relay, test } from "./isolation";
import { POINT } from "./connexions-fabric.gestes";

// Issue #282 : le refus « aucun point d'accès » dit d'où vient la plateforme cherchée (les sources
// du document résolu, héritées du canonique ou non) et, si l'entité a un point sur une autre
// plateforme, le nomme et donne la consigne de remplacement. Serveur 8793 (AUTH_API) : aucune
// donnée locale, la comparaison choisit vraiment un point d'accès. Chaque test publie sa copie
// isolée de Groupe Nordis après avoir réécrit la déclinaison nordis-es, `access_points.yaml` et,
// au besoin, les plateformes autorisées. Valeurs fictives : le point Fabric est celui des
// parcours Fabric (serveur, tenant et application inventés), rattaché à nordis-es.
//
// Oracles : l'issue #282 (« Attendu », exemple de message mot pour mot) et le message d'origine
// du refus, inchangé quand l'entité n'a aucun point ailleurs (plan 0042, S-0042-04).

// Le premier test du fichier paie le démarrage à froid : modèle de la démo, clone, adhésion,
// puis l'aperçu de chaque déclinaison sur le serveur 8793 (plus de 30 s au premier passage).
test.describe.configure({ timeout: 60_000 });

const FAB_ES = { ...POINT, id: "fab-es", entity: "nordis-es", owner: "sofia.r" };

/** Le message que cite l'issue, mot pour mot : surcharge de nordis-es qui ne remplace que n03,
 * sources n01 et n06 héritées du canonique (Databricks), point fab-es (Fabric) pour l'entité. */
const INHERITED = "Les sources de « nordis-es » (n01, n06, héritées du canonique) sont sur databricks, et aucun point databricks n'est déclaré pour cette entité ni pour le Groupe. Points déclarés pour nordis-es : fab-es (fabric). Pour lire ces données sur fabric, remplacez n01 et n06 dans la déclinaison (plateforme et table).";
/** Le message d'origine, quand l'entité n'a aucun point sur une autre plateforme. */
const ORIGINAL = "Aucun point d'accès databricks déclaré pour l'entité « nordis-es » ni point « Groupe ». Déclarez un point pour cette entité ou un point « Groupe ».";

type Edit = { override?: boolean; fabric?: boolean; points: string[] };

/** Retouche du clone avant publication : nordis-es passée en surcharge qui ne remplace que n03
 * (`override`), Fabric autorisé et fab-es déclaré (`fabric`), et seuls les points de la démo
 * nommés dans `points` gardés. */
function edit({ override = false, fabric = false, points }: Edit) {
  return (work: string) => {
    python(`import json,sys,yaml
from pathlib import Path
root=Path(sys.argv[1]); options=json.loads(sys.argv[2])
if options['override']:
    v=root/'variants/revenu-net/nordis-es.yaml'; d=yaml.safe_load(v.read_text(encoding='utf-8'))
    for key in ('graph','concepts'): d.pop(key,None)
    d['mode']='override'
    d['justification']="L'Espagne applique la TVA à 21 %."
    d['overrides']=[{'node':'n03','justification':'TVA espagnole à 21 %.','replace':{
        'id':'n03','type':'compute','label':'déduction des taxes','inputs':['n02'],
        'column':'montant_ht','expr':'montant_ttc / 1.21 - avoirs','column_type':'decimal'}}]
    v.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')
a=root/'access_points.yaml'; p=yaml.safe_load(a.read_text(encoding='utf-8'))
p['access_points']=[x for x in p['access_points'] if x['id'] in options['points']]
if options['fabric']:
    g=root/'governance.yaml'; d=yaml.safe_load(g.read_text(encoding='utf-8'))
    if 'fabric' not in d['allowed_platforms']: d['allowed_platforms'].append('fabric')
    g.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')
    p['access_points'].append(options['point'])
a.write_text(yaml.safe_dump(p,allow_unicode=True,sort_keys=False),encoding='utf-8')`, work, JSON.stringify({ override, fabric, points, point: FAB_ES }));
  };
}

const launchRegion = (page: Page) => page.getByRole("region", { name: "Lancement" });
const box = (page: Page, entity: string) => launchRegion(page).getByRole("checkbox", { name: new RegExp(entity) });
/** Le bloc d'une déclinaison dans le panneau de lancement : sa case et ce qui la suit. */
const variantBlock = (page: Page, entity: string): Locator =>
  launchRegion(page).locator(".launch-variant").filter({ has: page.getByRole("checkbox", { name: new RegExp(entity) }) });

/** Écran Comparaison de Revenu net ; nordis-es non comparable : décochée, inactive, et le geste
 * de la cocher reste sans effet. Rend la raison affichée sous la case. */
async function refused(page: Page, root: string) {
  await page.goto(`${root}/comparaison`);
  await expect(page.getByRole("heading", { level: 1, name: "Comparaison" })).toBeVisible();
  const es = box(page, "nordis-es");
  await expect(es).toBeDisabled();
  await expect(es).not.toBeChecked();
  await es.click({ force: true }); // le vrai clic, sur une case inactive
  await expect(es).not.toBeChecked();
  const reason = variantBlock(page, "nordis-es").getByText(/^Non comparable :/);
  await expect(reason).toBeVisible();
  return { es, reason };
}

test("[S-0042-05] Surcharge qui hérite des sources Databricks, entité avec un point Fabric : le refus nomme les sources héritées, fab-es et la consigne de remplacement", async ({ page, request }) => {
  // nordis-es en surcharge (n03 seul remplacé), Fabric autorisé, fab-es pour nordis-es ;
  // dbx-fr et snow-de gardés, snow-es retiré : l'entité n'a qu'un point, sur Fabric.
  const ws = await isolatedDemo(request, AUTH_API, edit({ override: true, fabric: true, points: ["dbx-fr", "snow-de"] }));
  await relay(page, AUTH_API);
  const { es, reason } = await refused(page, ws.root);

  // La ligne nomme la plateforme cherchée, celle des sources héritées.
  await expect(variantBlock(page, "nordis-es").locator("label")).toContainText("· Databricks");
  // Sous la case, le message complet de l'issue, qui sert aussi de description accessible.
  await expect(reason).toHaveText(`Non comparable : ${INHERITED}`);
  await expect(es).toHaveAccessibleDescription(`Non comparable : ${INHERITED}`);
  await expect(reason).not.toContainText("Déclarez un point pour cette entité ou un point « Groupe »");
  await expect(reason).not.toContainText("no_access_point");
  await expect(variantBlock(page, "nordis-es").getByText(/^Point d[’']accès :/)).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);
});

test("[S-0042-06] Entité sans aucun point : le refus garde le message d'origine, sans liste de points ni consigne de remplacement", async ({ page, request }) => {
  // Même surcharge, mais aucun point pour nordis-es, sur aucune plateforme.
  const ws = await isolatedDemo(request, AUTH_API, edit({ override: true, points: ["dbx-fr", "snow-de"] }));
  await relay(page, AUTH_API);
  const { es, reason } = await refused(page, ws.root);

  await expect(variantBlock(page, "nordis-es").locator("label")).toContainText("· Databricks");
  await expect(reason).toHaveText(`Non comparable : ${ORIGINAL}`);
  await expect(es).toHaveAccessibleDescription(`Non comparable : ${ORIGINAL}`);
  for (const absent of ["héritées du canonique", "Points déclarés", "remplacez", "Les sources de"]) {
    await expect(reason).not.toContainText(absent);
  }
  expect(await seriousViolations(page)).toEqual([]);
});

test("[S-0042-07] Déclinaison qui déclare ses propres sources (from scratch, Snowflake), entité avec un point Fabric : le refus ne dit pas « héritées du canonique »", async ({ page, request }) => {
  // nordis-es telle que la démo la déclare (from scratch, source n01 sur Snowflake), mais son
  // point snow-es remplacé par fab-es : aucun point Snowflake pour l'entité ni pour le Groupe.
  const ws = await isolatedDemo(request, AUTH_API, edit({ fabric: true, points: ["dbx-fr", "snow-de"] }));
  await relay(page, AUTH_API);
  const { es, reason } = await refused(page, ws.root);

  await expect(variantBlock(page, "nordis-es").locator("label")).toContainText("· Snowflake");
  await expect(reason).toContainText("Les sources de « nordis-es » (n01) sont sur snowflake, et aucun point snowflake n'est déclaré pour cette entité ni pour le Groupe.");
  await expect(reason).toContainText("Points déclarés pour nordis-es : fab-es (fabric).");
  await expect(reason).toContainText("Pour lire ces données sur fabric, remplacez n01 dans la déclinaison (plateforme et table).");
  await expect(reason).not.toContainText("héritées du canonique");
  await expect(es).toHaveAccessibleDescription(await reason.innerText());
  expect(await seriousViolations(page)).toEqual([]);
});
