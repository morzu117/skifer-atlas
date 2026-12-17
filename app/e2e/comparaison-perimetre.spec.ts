import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { API, seriousViolations } from "./demo";
import { isolatedDemo, python, test } from "./isolation";
import { useEntityIds } from "./entites.gestes";
import { cellByColumn } from "./table";

// Plan 0044, point 1 (ADR 0092) : le périmètre d'une entité appliqué en comparaison. Serveur
// principal (8799, anna.k), où la comparaison chiffrée s'exécute en local dans DuckDB sur les
// fichiers de core/tests/fixtures/compare/revenu-net (ATLAS_COMPARE_DATA). Les factures de
// nordis-de y mêlent deux entités, `entite = DE` (23 lignes) et `entite = AT` (18 lignes) :
// sans périmètre, la comparaison de nordis-de les lit toutes. Chaque test publie sa copie isolée
// de Groupe Nordis après avoir déclaré, dans `atlas.yaml`, le périmètre de nordis-de.
// Oracle : docs/plans/0044-entites-nom-et-perimetre.md, critères 3 et 4.

test.describe.configure({ timeout: 60_000 });

type Cell = { dims: Record<string, string>; canonical_value: number | null; variant_value: number | null; missing: string | null };
type Result = { entity: string; perimeter?: string[]; cells: Cell[] };
type Run = { status: string; error: string | null; results: Result[] };

/** Retouche du clone : nordis-de reçoit la forme objet, avec ce périmètre. */
function perimeterOfDe(perimeter: string[]) {
  return (work: string) => {
    useEntityIds(work);
    python(`import sys,json,yaml
from pathlib import Path
p=Path(sys.argv[1])/'atlas.yaml'
d=yaml.safe_load(p.read_text(encoding='utf-8'))
d['entities']=[{'id':e,'perimeter':json.loads(sys.argv[2])} if e=='nordis-de' else e for e in d['entities']]
p.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')`, work, JSON.stringify(perimeter));
  };
}

const launchRegion = (page: Page) => page.getByRole("region", { name: "Lancement" });
const launchButton = (page: Page) => page.getByRole("button", { name: /Lancer la comparaison|Relancer/ });
/** Le bloc d'une déclinaison dans le panneau de lancement : sa case et ce qui la suit. */
const variantBlock = (page: Page, entity: string): Locator =>
  launchRegion(page).locator(".launch-variant").filter({ has: page.getByRole("checkbox", { name: new RegExp(entity) }) });
const perimeterLine = (block: Locator) => block.getByText(/^Périmètre :/);

/** « Lancer la comparaison », puis le numéro de la comparaison lancée. */
async function launch(page: Page): Promise<number> {
  await launchButton(page).click();
  await expect(page.getByRole("button", { name: "Relancer" })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/id=\d+/);
  return Number(new URL(page.url().replace("/#/", "/")).searchParams.get("id"));
}

async function finished(request: APIRequestContext, api: string, id: number): Promise<Run> {
  let run: Run | undefined;
  await expect.poll(async () => {
    run = (await (await request.get(`${api}/comparisons/${id}`)).json()) as Run;
    return run.status;
  }, { timeout: 60_000 }).not.toBe("running");
  return run!;
}

/** Détail de nordis-de : la valeur de la colonne « Entité » de chaque ligne. */
async function detailEntities(page: Page) {
  await page.getByRole("link", { name: /Revenu net × nordis-de :/ }).click();
  const detail = page.getByRole("region", { name: /Détail · Revenu net · nordis-de · par Mois fiscal × Entité/ });
  const table = detail.getByRole("table");
  const rows = table.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  const values: string[] = [];
  for (const row of await rows.all()) {
    values.push((await (await cellByColumn(row, table, "Entité")).innerText()).trim());
    await expect(row).not.toContainText("absente");
  }
  return { detail, values };
}

test("[S-0044-03] périmètre entite:equals:DE sur nordis-de : l'aperçu l'affiche, le détail ne contient que des cellules DE, lues des deux côtés", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, perimeterOfDe(["entite:equals:DE"]));
  await page.goto(`${ws.root}/comparaison`);
  await expect(page.getByRole("heading", { level: 1, name: "Comparaison" })).toBeVisible();
  // Aperçu : le périmètre sous nordis-de seulement.
  await expect(perimeterLine(variantBlock(page, "nordis-de"))).toHaveText("Périmètre : entite:equals:DE");
  await expect(perimeterLine(variantBlock(page, "nordis-fr"))).toHaveCount(0);
  await expect(perimeterLine(variantBlock(page, "nordis-es"))).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /nordis-de/ })).toBeChecked();
  expect(await seriousViolations(page)).toEqual([]);

  const id = await launch(page);
  const { values } = await detailEntities(page);
  expect(values.length).toBeGreaterThan(0);
  expect(new Set(values)).toEqual(new Set(["DE"]));
  expect(await seriousViolations(page)).toEqual([]);

  // Résultat enregistré : cellules DE seulement, valeur canonique et valeur de la déclinaison
  // dans chacune (les deux côtés filtrés), et le périmètre appliqué conservé.
  const run = await finished(request, ws.api, id);
  expect(run.status, run.error ?? "").toBe("done");
  const de = run.results.find((r) => r.entity === "nordis-de")!;
  expect(de.perimeter).toEqual(["entite:equals:DE"]);
  expect(de.cells.length).toBe(values.length);
  for (const cell of de.cells) {
    expect(cell.dims.entite).toBe("DE");
    expect(cell.missing).toBeNull();
    expect(cell.canonical_value).not.toBeNull();
    expect(cell.variant_value).not.toBeNull();
  }
  // Les autres entités n'ont pas de périmètre.
  for (const other of run.results.filter((r) => r.entity !== "nordis-de")) expect(other.perimeter ?? []).toEqual([]);
});

test("[S-0044-03] contraste, sans périmètre : la comparaison de nordis-de montre aussi des cellules d'une autre entité", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, useEntityIds);
  await page.goto(`${ws.root}/comparaison`);
  await expect(page.getByRole("checkbox", { name: /nordis-de/ })).toBeChecked();
  await expect(variantBlock(page, "nordis-de")).toBeVisible();
  await expect(launchRegion(page).getByText(/^Périmètre :/)).toHaveCount(0);
  const id = await launch(page);
  const { values } = await detailEntities(page);
  expect(values).toContain("DE");
  expect(values.some((value) => value !== "DE")).toBe(true);
  const run = await finished(request, ws.api, id);
  const de = run.results.find((r) => r.entity === "nordis-de")!;
  expect(de.perimeter ?? []).toEqual([]);
  expect(de.cells.some((cell) => cell.dims.entite !== "DE")).toBe(true);
});

test("[S-0044-04] périmètre sur un attribut introuvable : nordis-de non comparable, le message nomme l'entité, rien ne s'exécute", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, perimeterOfDe(["pays:equals:DE"]));
  await page.goto(`${ws.root}/comparaison`);
  const box = page.getByRole("checkbox", { name: /nordis-de/ });
  await expect(box).toBeDisabled();
  await expect(box).not.toBeChecked();
  const reason = variantBlock(page, "nordis-de").getByText(/^Non comparable :/);
  await expect(reason).toBeVisible();
  await expect(reason).toContainText("Périmètre de l'entité nordis-de : ");
  await expect(reason).toContainText("pays");
  await expect(box).toHaveAccessibleDescription(await reason.innerText());
  // Les autres déclinaisons restent comparables.
  for (const entity of ["nordis-fr", "nordis-es"]) {
    await expect(page.getByRole("checkbox", { name: new RegExp(entity) })).toBeEnabled();
  }
  expect(await seriousViolations(page)).toEqual([]);

  // Avant toute exécution : aperçu et lancement refusés en 422, aucune comparaison enregistrée.
  const body = { kpi_id: "revenu-net", variants: ["nordis-de"], scope_id: "fy2026-mois-entite" };
  for (const path of ["comparisons/preview", "comparisons"]) {
    const response = await request.post(`${ws.api}/${path}`, { data: body });
    expect(response.status(), path).toBe(422);
    const { detail } = (await response.json()) as { detail: { code: string; message: string; issues?: { code: string; message: string }[] } };
    expect(detail.message, path).toMatch(/^Périmètre de l'entité nordis-de : /);
    expect(detail.issues?.[0]?.code, path).toMatch(/^scope_(dimension_unavailable|invalid_perimeter)$/);
  }
  const history = (await (await request.get(`${ws.api}/comparisons`)).json()) as unknown[];
  expect(history).toEqual([]);
});
