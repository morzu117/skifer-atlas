import { expect, type Page } from "@playwright/test";
import { seriousViolations } from "./demo";
import { test } from "./isolation";
import {
  RELOCATION, UNDECLARED, bottom, demoWithEs, editorScenarios, openEsEditor, props, relocate,
} from "./relocalisation.shared";

// ADR 0097 (issue #283) sous Chromium : l'éditeur (S-0097-01, aussi sous WebKit), la soumission
// (S-0097-02), la comparaison (S-0097-03, S-0097-04) et la fiche (S-0097-05). Chaque test publie
// sa copie isolée de Groupe Nordis sur le serveur principal (8799, données locales : l'aperçu de
// comparaison n'a pas besoin de point d'accès), après avoir réécrit la déclinaison nordis-es.

// Le premier test paie le démarrage à froid : modèle de la démo, clone, adhésion, index.
test.describe.configure({ timeout: 90_000 });

for (const [title, run] of editorScenarios()) test(title, run);

/** L'entrée de la file ouverte par `?n=` : celle de la proposition sélectionnée. */
const selectedEntry = (page: Page) =>
  page.getByRole("list", { name: "File des propositions" }).locator('a[aria-current="true"]');
/** La valeur d'un fait (`dt`/`dd`) du récapitulatif de soumission. */
const fact = (scope: ReturnType<Page["getByRole"]>, term: string) =>
  scope.locator("dl.facts > div").filter({ has: scope.page().locator("dt", { hasText: term }) }).locator("dd");
const diffItem = (scope: ReturnType<Page["getByRole"]>, node: string) =>
  scope.locator(".diff-item").filter({ has: scope.page().locator(".diff-node", { hasText: new RegExp(`^${node}$`) }) });

test("[S-0097-02] Soumission de n01 et n06 relocalisées avec le point déclaré n03 : nature « Point déclaré », une validation, sans validation canonique ; le diff porte la mention de relocalisation", async ({ page, request }) => {
  const ws = await demoWithEs(request);
  await openEsEditor(page, ws.root);
  await relocate(page, "n01");
  await relocate(page, "n06");
  await expect(props(page).getByRole("status").filter({ hasText: RELOCATION })).toBeVisible();
  await expect(bottom(page).getByText(/n'est pas un point de variation déclaré/)).toHaveCount(0);
  await expect(bottom(page).getByRole("listitem").filter({ hasText: "ERREUR" })).toHaveCount(0);

  await page.getByRole("button", { name: "Soumettre la proposition" }).click();
  const dialog = page.getByRole("dialog", { name: "Soumettre la proposition" });
  await expect(fact(dialog, "Nature")).toHaveText("Point déclaré");
  await expect(fact(dialog, "Domaine")).toHaveText("finance");
  // Niveau « déclinaisons » de governance.yaml (variants: 1), pas le niveau canonique (2).
  await expect(fact(dialog, "Validations requises")).toHaveText("1");
  await expect(dialog.getByText("Validation canonique exigée")).toHaveCount(0);
  await expect(dialog.getByText(UNDECLARED)).toHaveCount(0);
  await expect(dialog.getByText("Hors points déclarés")).toHaveCount(0);

  // Le diff au canonique : n01 et n06 relocalisées, n03 point déclaré.
  const diff = dialog.getByRole("region", { name: "Écarts" });
  for (const node of ["n01", "n06"]) {
    await expect(diffItem(diff, node)).toHaveCount(1);
    await expect(diffItem(diff, node).locator(".diff-head")).toContainText(RELOCATION);
  }
  await expect(diffItem(diff, "n03").locator(".diff-head")).toContainText("Normal · point déclaré");
  await expect(diff.getByText("Hors points déclarés")).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);

  await dialog.getByLabel(/Justification/).fill("Nordis Espagne lit ses factures sur Fabric.");
  await dialog.getByRole("button", { name: "Soumettre", exact: true }).click();
  const created = page.getByRole("heading", { name: /Proposition n° \d+ créée/ });
  await expect(created).toBeVisible();
  const n = Number((await created.textContent())!.match(/n° (\d+)/)![1]);

  // Dans la file : point déclaré, une validation, sans « canonique requis ».
  await page.goto(`${ws.root}/propositions?n=${n}&status=open&domain=tous`);
  const entry = selectedEntry(page);
  await expect(entry).toContainText("Revenu net · nordis-es");
  await expect(entry.locator(".badge")).toHaveText("Point déclaré");
  await expect(entry).toContainText("Validations : 0 / 1");
  await expect(entry).not.toContainText("canonique requis");
  expect(await seriousViolations(page)).toEqual([]);
});

const BANNER = "Surcharge hors des points déclarés";
/** Écran Comparaison de Revenu net, aperçu prêt : le bandeau hors points de nordis-de (n02 et
 * semantics.timezone, surcharges hors points de la démo) atteste que l'aperçu des trois
 * déclinaisons est rendu. */
async function comparisonReady(page: Page, root: string) {
  await page.goto(`${root}/comparaison`);
  await expect(page.getByRole("heading", { level: 1, name: "Comparaison" })).toBeVisible();
  const launch = page.getByRole("region", { name: "Lancement" });
  for (const entity of ["nordis-de", "nordis-es", "nordis-fr"]) {
    await expect(launch.getByRole("checkbox", { name: new RegExp(entity) })).toBeChecked();
  }
  const banners = page.getByRole("alert").filter({ hasText: BANNER });
  const de = banners.filter({ hasText: "nordis-de surcharge" });
  await expect(de).toHaveCount(1);
  await expect(de).toContainText("n02");
  return banners;
}

test("[S-0097-03] Comparaison : nordis-es, sources n01 et n06 relocalisées sur Fabric, n'a pas de bandeau « Surcharge hors des points déclarés » ; nordis-de garde le sien", async ({ page, request }) => {
  const ws = await demoWithEs(request, { relocate: ["n01", "n06"] });
  const banners = await comparisonReady(page, ws.root);
  await expect(banners).toHaveCount(1);
  await expect(banners.first()).toContainText("hors des points de variation déclarés : l'écart sera signalé.");
  await expect(page.getByText(/nordis-es surcharge/)).toHaveCount(0);
  await expect(page.getByRole("alert").filter({ hasText: "nordis-es" })).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);
});

test("[S-0097-04] Comparaison : une source relocalisée dont une colonne change de type garde le bandeau hors points, pour ce seul nœud", async ({ page, request }) => {
  const ws = await demoWithEs(request, { relocate: ["n01", "n06"], avoirs: "double" });
  const banners = await comparisonReady(page, ws.root);
  await expect(banners).toHaveCount(2);
  const es = banners.filter({ hasText: "nordis-es" });
  await expect(es).toContainText("nordis-es surcharge n01 hors des points de variation déclarés : l'écart sera signalé.");
  await expect(es).not.toContainText("n06");
  expect(await seriousViolations(page)).toEqual([]);
});

test("[S-0097-05] Fiche : la déclinaison relocalisée compte ses relocalisations, sans « hors points déclarés » ; son diff au canonique porte la mention", async ({ page, request }) => {
  const ws = await demoWithEs(request, { relocate: ["n01", "n06"] });
  await page.goto(`${ws.root}/fiche/revenu-net?tab=declinaisons`);
  const table = page.getByRole("table");
  const es = table.getByRole("row").filter({ hasText: "nordis-es" });
  await expect(es).toContainText("Surcharge · 3");
  // Mention du style guide, accordée au nombre (« 2 relocalisations ») dans la colonne Surcharges.
  // Cellules : Mode, Surcharges, Justification, Candidate (l'entité est l'en-tête de ligne).
  await expect(es.getByRole("cell").nth(1)).toHaveText(/^3, dont 2 relocalisations? : plateforme et table de l’entité$/i);
  await expect(es).not.toContainText("hors points déclarés");
  // Non-régression : nordis-de garde ses deux surcharges hors points, sans relocalisation.
  const de = table.getByRole("row").filter({ hasText: "nordis-de" });
  await expect(de).toContainText("3, dont 2 hors points déclarés");
  await expect(de).not.toContainText(/relocalisation/i);
  expect(await seriousViolations(page)).toEqual([]);

  // La fiche de la déclinaison, comparée au canonique.
  await es.getByRole("link", { name: "nordis-es" }).click();
  await expect(page).toHaveURL(/fiche\/revenu-net--nordis-es/);
  await page.getByRole("link", { name: "Comparer au canonique" }).click();
  const diff = page.getByRole("region", { name: /^Diff de .* au canonique$/ });
  for (const node of ["n01", "n06"]) await expect(diffItem(diff, node).locator(".diff-head")).toContainText(RELOCATION);
  await expect(diffItem(diff, "n03").locator(".diff-head")).toContainText("Normal · point déclaré");
  await expect(diff.getByText("Hors points déclarés")).toHaveCount(0);
  // Sur le graphe de la déclinaison, la carte de chaque source relocalisée le dit.
  const variantGraph = diff.getByRole("figure", { name: /^Graphe : Déclinaison/ });
  for (const node of ["n01", "n06"]) {
    await expect(variantGraph.locator(".graph-card").filter({ has: page.locator(".graph-card-id", { hasText: new RegExp(`^${node}$`) }) })).toContainText("Relocalisation");
  }
  expect(await seriousViolations(page)).toEqual([]);
});
