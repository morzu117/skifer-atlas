import { connect } from "node:net";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { FAKE_DATABRICKS, seriousViolations } from "./demo";
import { AUTH_API, isolatedDemo, python, relay, test } from "./isolation";

// Plan 0042, ADR 0090 : un point d'accès sans entité, dit « Groupe », sert toutes les entités.
// Serveur 8793 (AUTH_API) : aucune donnée locale, la comparaison choisit vraiment un point
// d'accès et part sur le faux Databricks (8796). Chaque test publie sa copie isolée de Groupe
// Nordis après avoir réécrit `access_points.yaml` : les points déclarés sont des copies du
// point dbx-fr de la démo (même hôte, même warehouse), sous un autre identifiant, avec ou
// sans entité. nordis-fr et nordis-de lisent Databricks ; nordis-es, Snowflake.
//
// Le faux ne calcule pas le SQL métier (il rend mois/ca) : les requêtes des deux déclinaisons
// lui parviennent et en reviennent, puis le rapprochement échoue faute des colonnes du KPI.
// Ce que ces scénarios vérifient, c'est le point d'accès retenu, affiché et utilisé.

type Declared = { from: string; id: string; entity?: string };
type RunEntry = { variant_id: string; side: string; platform: string; access_point: string | null; status: string; row_count: number | null };
type Run = { status: string; error: string | null; runs: RunEntry[] };

/** Retouche du clone avant publication : `access_points.yaml` ne déclare que `points`, copiés
 * des points de la démo (`from`), renommés, avec l'entité donnée ou sans entité (« Groupe »). */
function declare(points: Declared[]) {
  return (work: string) => {
    python(`import sys,json,yaml
from pathlib import Path
p=Path(sys.argv[1])/'access_points.yaml'
d=yaml.safe_load(p.read_text(encoding='utf-8'))
by={a['id']:a for a in d['access_points']}
out=[]
for w in json.loads(sys.argv[2]):
    a=dict(by[w['from']])
    a['id']=w['id']
    a.pop('entity',None)
    if w.get('entity'):
        a['entity']=w['entity']
    out.append(a)
d['access_points']=out
p.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')`, work, JSON.stringify(points));
  };
}

async function configure(request: APIRequestContext, data = {}) {
  expect((await request.post(`${FAKE_DATABRICKS}/__test__/configure`, { data })).ok()).toBe(true);
}
const statements = async (request: APIRequestContext) =>
  ((await (await request.get(`${FAKE_DATABRICKS}/__test__/state`)).json()) as { statements: number }).statements;

/** Port du retour OAuth des points d'accès Databricks (playwright.config.ts). */
const OAUTH_PORT = 8020;
const listening = (port: number) => new Promise<boolean>((resolve) => {
  const socket = connect(port, "127.0.0.1");
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("error", () => resolve(false));
});

const launchRegion = (page: Page) => page.getByRole("region", { name: "Lancement" });
const launchButton = (page: Page) => page.getByRole("button", { name: /Lancer la comparaison|Relancer/ });
/** Le bloc d'une déclinaison dans le panneau de lancement : sa case et ce qui la suit. */
const variantBlock = (page: Page, entity: string): Locator =>
  launchRegion(page).locator(".launch-variant").filter({ has: page.getByRole("checkbox", { name: new RegExp(entity) }) });
const accessLine = (block: Locator) => block.getByText(/^Point d[’']accès :/);

/** Aperçu dont les déclinaisons demandées sont exactement `entities`. */
function previewOf(page: Page, entities: string[]) {
  const wanted = [...entities].sort().join();
  return page.waitForResponse((r) => r.url().endsWith("/comparisons/preview")
    && [...((JSON.parse(r.request().postData() ?? "{}") as { variants?: string[] }).variants ?? [])].sort().join() === wanted);
}

/** Écran Comparaison : toutes les cases décochées, puis nordis-fr et nordis-de cochées. */
async function chooseFrAndDe(page: Page, root: string) {
  await page.goto(`${root}/comparaison`);
  for (const entity of ["nordis-de", "nordis-es", "nordis-fr"]) {
    await page.getByRole("checkbox", { name: new RegExp(entity) }).uncheck();
  }
  const previewed = previewOf(page, ["nordis-fr", "nordis-de"]);
  for (const entity of ["nordis-fr", "nordis-de"]) {
    const box = page.getByRole("checkbox", { name: new RegExp(entity) });
    await expect(box, `${entity} comparable`).toBeEnabled();
    await box.check();
  }
  return previewed;
}

async function finished(request: APIRequestContext, api: string, id: number): Promise<Run> {
  let run: Run | undefined;
  await expect.poll(async () => {
    run = (await (await request.get(`${api}/comparisons/${id}`)).json()) as Run;
    return run.status;
  }, { timeout: 60_000 }).not.toBe("running");
  return run!;
}

/** Les exécutions, triées : (déclinaison, côté, point d'accès, statut). */
const executions = (run: Run) => run.runs
  .map(({ variant_id, side, platform, access_point, status }) => ({ variant_id, side, platform, access_point, status }))
  .sort((a, b) => `${a.variant_id}/${a.side}`.localeCompare(`${b.variant_id}/${b.side}`));

test.beforeEach(async ({ request }) => { await configure(request); });

test("[S-0042-01] Un seul point « Groupe » Databricks : une connexion depuis Mes connexions, nordis-fr et nordis-de lancées sur ce point", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API, declare([{ from: "dbx-fr", id: "dbx-groupe" }]));
  await relay(page, AUTH_API);
  const authorizations: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && /\/connections\/[^/]+\/authorize$/.test(r.url())) authorizations.push(r.url()); });
  const popups: Page[] = [];
  page.on("popup", (popup) => { popups.push(popup); });

  // Mes connexions : le seul point, affiché « Groupe », une seule autorisation OAuth.
  await page.goto(`${ws.root}/connexions`);
  const table = page.getByRole("table", { name: "Points d'accès de l'espace" });
  await expect(table.getByRole("row")).toHaveCount(2); // en-tête et le seul point
  const row = table.getByRole("row").filter({ has: page.getByRole("button", { name: "Se connecter à Databricks · dbx-groupe" }) });
  await expect(row).toContainText("Groupe · OAuth");
  await expect(row).toContainText("Jamais connecté");
  await row.getByRole("button", { name: "Se connecter à Databricks · dbx-groupe" }).click();
  await expect.poll(() => popups.length).toBe(1);
  await expect(popups[0].getByText(/Connexion réussie/)).toBeVisible();
  await popups[0].close();
  const connected = table.getByRole("row").filter({ has: page.getByRole("button", { name: "Révoquer Databricks · dbx-groupe" }) });
  await expect(connected.getByRole("cell", { name: /^Connecté ?· ?session OAuth$/ })).toBeVisible();
  expect(authorizations).toHaveLength(1);

  // Comparaison : nordis-fr et nordis-de cochées, le panneau nomme le point « Groupe » pour chacune.
  const previewed = await chooseFrAndDe(page, ws.root);
  expect(previewed.status(), await previewed.text()).toBe(200);
  for (const entity of ["nordis-fr", "nordis-de"]) {
    await expect(accessLine(variantBlock(page, entity))).toHaveText(/^Point d[’']accès : dbx-groupe · Groupe$/);
  }
  await expect(page.getByText("Connexion requise", { exact: true })).toHaveCount(0);
  for (const title of ["Point d’accès absent", "Plusieurs points d’accès possibles"]) {
    await expect(launchRegion(page).getByText(title)).toHaveCount(0);
  }
  await expect(launchRegion(page).getByText(/^Non comparable/)).toHaveCount(1); // nordis-es : plus de point Snowflake
  await expect(launchButton(page)).not.toHaveAttribute("aria-disabled", "true");
  expect(await seriousViolations(page)).toEqual([]);

  // Lancement : accepté sans nouvelle demande de connexion, les deux déclinaisons partent.
  const before = await statements(request);
  const started = page.waitForResponse((r) => r.url().endsWith("/comparisons") && r.request().method() === "POST");
  await launchButton(page).click();
  const launched = await started;
  expect(launched.status(), await launched.text()).toBe(202);
  const { id } = (await launched.json()) as { id: number };
  // Une seule barre Databricks pour les deux déclinaisons, dans l'ordre où elles ont été cochées.
  await expect(page.getByRole("progressbar", { name: "Databricks · nordis-fr, nordis-de" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Relancer" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Connexion requise", { exact: true })).toHaveCount(0);
  expect(popups).toHaveLength(1);
  expect(authorizations).toHaveLength(1);

  // Côté serveur : canonique puis déclinaison de chaque entité, tous sur dbx-groupe, et leurs
  // résultats revenus du faux Databricks (trois lignes chacun).
  const run = await finished(request, ws.api, id);
  expect(executions(run)).toEqual([
    { variant_id: "revenu-net--nordis-de", side: "canonical", platform: "databricks", access_point: "dbx-groupe", status: "done" },
    { variant_id: "revenu-net--nordis-de", side: "variant", platform: "databricks", access_point: "dbx-groupe", status: "done" },
    { variant_id: "revenu-net--nordis-fr", side: "canonical", platform: "databricks", access_point: "dbx-groupe", status: "done" },
    { variant_id: "revenu-net--nordis-fr", side: "variant", platform: "databricks", access_point: "dbx-groupe", status: "done" },
  ]);
  expect(run.runs.map((r) => r.row_count)).toEqual([3, 3, 3, 3]);
  expect(await statements(request) - before).toBe(4);
  expect(String(run.error ?? "")).not.toMatch(/needs_auth|not_connected|access_expired/);
  await page.goto("about:blank");
});

test("[S-0042-02] Un point propre à nordis-fr et un point « Groupe » : nordis-fr prend le sien, nordis-de le point « Groupe »", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API, declare([
    { from: "dbx-fr", id: "dbx-fr", entity: "nordis-fr" },
    { from: "dbx-fr", id: "dbx-groupe" },
  ]));
  await relay(page, AUTH_API);
  const previewed = await chooseFrAndDe(page, ws.root);
  expect(previewed.status(), await previewed.text()).toBe(200);
  const fr = variantBlock(page, "nordis-fr");
  const de = variantBlock(page, "nordis-de");
  await expect(accessLine(fr)).toHaveText(/^Point d[’']accès : dbx-fr$/);
  await expect(fr).not.toContainText("Groupe");
  await expect(accessLine(de)).toHaveText(/^Point d[’']accès : dbx-groupe · Groupe$/);
  expect(await seriousViolations(page)).toEqual([]);

  // Une connexion par point retenu, demandée depuis l'écran, puis le lancement.
  const required = page.getByRole("alert").filter({ hasText: "Connexion requise" });
  await expect(required).toBeVisible();
  for (const point of ["dbx-fr", "dbx-groupe"]) {
    const opened = page.waitForEvent("popup");
    await page.getByRole("button", { name: `Se connecter à ${point}` }).click();
    const popup = await opened;
    await expect(popup.getByText(/Connexion réussie/)).toBeVisible();
    await popup.close();
    await expect(page.getByRole("button", { name: `Se connecter à ${point}` })).toHaveCount(0);
    // Le retour OAuth (127.0.0.1:8020) se ferme en tâche de fond après le succès : la
    // connexion suivante attend qu'il soit libéré, comme une personne qui revient à l'écran.
    await expect.poll(() => listening(OAUTH_PORT)).toBe(false);
  }
  await expect(page.getByText("Connexion requise", { exact: true })).toHaveCount(0);
  const started = page.waitForResponse((r) => r.url().endsWith("/comparisons") && r.request().method() === "POST");
  await launchButton(page).click();
  const launched = await started;
  expect(launched.status(), await launched.text()).toBe(202);
  const { id } = (await launched.json()) as { id: number };
  await expect(page.getByRole("button", { name: "Relancer" })).toBeVisible({ timeout: 30_000 });
  const run = await finished(request, ws.api, id);
  expect(executions(run).map(({ variant_id, side, access_point, status }) => [variant_id, side, access_point, status])).toEqual([
    ["revenu-net--nordis-de", "canonical", "dbx-groupe", "done"],
    ["revenu-net--nordis-de", "variant", "dbx-groupe", "done"],
    ["revenu-net--nordis-fr", "canonical", "dbx-fr", "done"],
    ["revenu-net--nordis-fr", "variant", "dbx-fr", "done"],
  ]);
  await page.goto("about:blank");
});

test("[S-0042-02] Démo telle quelle, un point par entité : le panneau nomme dbx-fr et snow-es, sans mention « Groupe »", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API);
  await relay(page, AUTH_API);
  // nordis-de n'a pas de point Databricks dans la démo : non comparable, et non cochée.
  const previewed = previewOf(page, ["nordis-fr", "nordis-es"]);
  await page.goto(`${ws.root}/comparaison`);
  expect((await previewed).status()).toBe(200);
  await expect(page.getByRole("checkbox", { name: /nordis-de/ })).toBeDisabled();
  await expect(accessLine(variantBlock(page, "nordis-fr"))).toHaveText(/^Point d[’']accès : dbx-fr$/);
  await expect(accessLine(variantBlock(page, "nordis-es"))).toHaveText(/^Point d[’']accès : snow-es$/);
  await expect(accessLine(variantBlock(page, "nordis-de"))).toHaveCount(0);
  await expect(launchRegion(page).getByText(/^Point d[’']accès :/)).toHaveCount(2);
  await expect(launchRegion(page).getByText(/· Groupe/)).toHaveCount(0);
});

/** La raison affichée sous une déclinaison non comparable, aussi description de sa case. */
async function unavailable(page: Page, entity: string) {
  const box = page.getByRole("checkbox", { name: new RegExp(entity) });
  await expect(box).toBeDisabled();
  await expect(box).not.toBeChecked();
  const reason = variantBlock(page, entity).getByText(/^Non comparable :/);
  await expect(reason).toBeVisible();
  await expect(box).toHaveAccessibleDescription(await reason.innerText());
  return reason;
}

/** Le même choix, demandé à l'aperçu pour les deux déclinaisons : le code d'erreur. */
async function previewCode(request: APIRequestContext, api: string) {
  const response = await request.post(`${api}/comparisons/preview`, { data: { kpi_id: "revenu-net", variants: ["nordis-fr", "nordis-de"], scope_id: "fy2026-mois-entite" } });
  expect(response.status()).toBe(422);
  return ((await response.json()) as { detail: { code: string; message: string } }).detail;
}

test("[S-0042-03] Deux points « Groupe » Databricks, sans point propre : nordis-fr et nordis-de non comparables, l'ambiguïté nomme les deux points", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API, declare([
    { from: "dbx-fr", id: "dbx-groupe-a" },
    { from: "dbx-fr", id: "dbx-groupe-b" },
  ]));
  await relay(page, AUTH_API);
  await page.goto(`${ws.root}/comparaison`);
  for (const entity of ["nordis-fr", "nordis-de"]) {
    const reason = await unavailable(page, entity);
    await expect(reason).toContainText("dbx-groupe-a");
    await expect(reason).toContainText("dbx-groupe-b");
    await expect(reason).toContainText(entity);
    await expect(reason).not.toContainText("ambiguous_access_point");
  }
  await expect(launchRegion(page).getByText(/^Point d[’']accès :/)).toHaveCount(0);
  await expect(launchButton(page)).toHaveAttribute("aria-disabled", "true");
  expect(await seriousViolations(page)).toEqual([]);
  const detail = await previewCode(request, ws.api);
  expect(detail.code).toBe("ambiguous_access_point");
  expect(detail.message).toMatch(/dbx-groupe-a.*dbx-groupe-b/);
});

test("[S-0042-04] Aucun point Databricks : nordis-fr et nordis-de non comparables, le message cite un point pour l'entité ou un point « Groupe »", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API, declare([
    { from: "snow-de", id: "snow-de", entity: "nordis-de" },
    { from: "snow-es", id: "snow-es", entity: "nordis-es" },
  ]));
  await relay(page, AUTH_API);
  const previewed = previewOf(page, ["nordis-es"]);
  await page.goto(`${ws.root}/comparaison`);
  for (const entity of ["nordis-fr", "nordis-de"]) {
    const reason = await unavailable(page, entity);
    await expect(reason).toContainText(entity);
    await expect(reason).toContainText(/pour (cette|l['’])entité/);
    await expect(reason).toContainText(/point « Groupe »/);
    await expect(reason).not.toContainText("no_access_point");
  }
  // nordis-es garde son point propre : comparable, sans mention « Groupe ».
  await expect(page.getByRole("checkbox", { name: /nordis-es/ })).toBeChecked();
  expect((await previewed).status()).toBe(200);
  await expect(accessLine(variantBlock(page, "nordis-es"))).toHaveText(/^Point d[’']accès : snow-es$/);
  expect(await seriousViolations(page)).toEqual([]);
  const detail = await previewCode(request, ws.api);
  expect(detail.code).toBe("no_access_point");
  expect(detail.message).toMatch(/« Groupe »/);
});
