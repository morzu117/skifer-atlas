import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { FAKE_SNOWFLAKE, seriousViolations } from "./demo";
import { AUTH_API, isolatedDemo, relay, test } from "./isolation";
import {
  connectRow, declare, DBX_FR, editButton, editDbxFrToGroupe, editPanel, mergeFromProposals, openConnections, openedProposal,
  pointsOnMain, REMOVAL_TEXT, remoteState, removalPanel, removeButton, rowOf, table, typeInto,
} from "./modifier-point.gestes";

// Plan 0043, ADR 0091 : modifier ou retirer un point d'accès depuis l'écran Connexions, par le
// vrai geste. Chaque test a sa copie isolée de Groupe Nordis sur le serveur de julien.h (8793),
// seul référent de l'espace : il propose, puis fusionne seul depuis l'écran Propositions. Les
// effets se lisent sur la branche principale du dépôt distant, puis à l'écran.

test.beforeEach(async ({ page }) => { await relay(page, AUTH_API); });

test("[S-0043-01] « Modifier » dbx-fr : panneau pré-rempli, entité « Groupe », justification ; une fois fusionnée, dbx-fr n'a plus d'entité et la ligne affiche « Groupe »", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API);
  await openConnections(page, ws);
  // « Modifier » et « Retirer » sur chaque point déclaré (dbx-fr, snow-de, snow-es).
  for (const id of ["dbx-fr", "snow-de", "snow-es"]) {
    await expect(editButton(page, id)).toBeVisible();
    await expect(removeButton(page, id)).toBeVisible();
  }
  await editButton(page, "dbx-fr").click();
  await expect(editPanel(page, "dbx-fr")).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await editDbxFrToGroupe(page, request, ws);
});

test("[S-0043-02] Identifiant et plateforme figés ; sans changement, « Proposer la modification » est inactif ; par l'API, changer la plateforme répond 422 sans branche", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API);
  await openConnections(page, ws);
  await editButton(page, "dbx-fr").click();
  const panel = editPanel(page, "dbx-fr");
  const submit = panel.getByRole("button", { name: "Proposer la modification" });
  await typeInto(page, panel.getByRole("textbox", { name: "Justification" }), "Aucun changement.");
  await expect(submit).toBeDisabled();

  // L'identifiant ne se modifie pas au clavier, la plateforme ne se choisit pas.
  const id = panel.getByRole("textbox", { name: "Identifiant" });
  await id.click();
  await page.keyboard.press("End");
  await page.keyboard.type("-bis");
  await expect(id).toHaveValue("dbx-fr");
  await expect(panel.getByRole("combobox", { name: /Plateforme/ })).toBeDisabled();
  await expect(submit).toBeDisabled();

  // Un champ changé puis remis à sa valeur : de nouveau rien à proposer.
  const freshness = panel.getByRole("textbox", { name: "Fraîcheur" });
  await freshness.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" (corrigée)");
  await expect(submit).toBeEnabled();
  for (let i = 0; i < " (corrigée)".length; i++) await page.keyboard.press("Backspace");
  await expect(freshness).toHaveValue("Quotidienne · 06:10");
  await expect(submit).toBeDisabled();
  const entity = panel.getByRole("combobox", { name: "Entité" });
  await entity.selectOption({ label: "Groupe" });
  await expect(submit).toBeEnabled();
  await entity.selectOption({ label: "nordis-fr" });
  await expect(submit).toBeDisabled();

  // Par l'API : dbx-fr déclaré en Snowflake, refusé sans créer de branche.
  const state = remoteState(ws.remote);
  const changed = await request.post(`${ws.api}/connections`, {
    data: {
      access_point: { id: "dbx-fr", platform: "snowflake", host: FAKE_SNOWFLAKE, account: "nordis-fr", warehouse: "WH_FINANCE", auth: "sso", schema: "FIN_GOLD.PUBLIC", entity: "nordis-fr", owner: "claire.m" },
      justification: "Changer de plateforme.",
    },
  });
  expect(changed.status(), await changed.text()).toBe(422);
  const detail = ((await changed.json()) as { detail: { code: string; message: string } }).detail;
  expect(detail.code).toBe("invalid_access_point");
  expect(detail.message).toMatch(/plateforme/i);
  expect(remoteState(ws.remote)).toEqual(state);
  expect(pointsOnMain(ws.remote)["dbx-fr"]).toEqual(DBX_FR);
});

test("[S-0043-03] « Retirer » dbx-de connecté : panneau, justification, « Proposer le retrait » ; une fois fusionnée, la ligne disparaît et le token est effacé au chargement suivant", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API, declare([
    { from: "dbx-fr", id: "dbx-fr", entity: "nordis-fr" },
    { from: "dbx-fr", id: "dbx-de", entity: "nordis-de" },
  ]));
  const declared = pointsOnMain(ws.remote);
  await openConnections(page, ws);
  await expect(rowOf(page, "dbx-de")).toContainText("Jamais connecté");
  await connectRow(page, "dbx-de");

  await removeButton(page, "dbx-de").click();
  const panel = removalPanel(page, "dbx-de");
  await expect(panel).toBeVisible();
  await expect(panel.getByText(REMOVAL_TEXT, { exact: true })).toBeVisible();
  const submit = panel.getByRole("button", { name: "Proposer le retrait" });
  await expect(submit).toBeDisabled();
  expect(await seriousViolations(page)).toEqual([]);
  await typeInto(page, panel.getByRole("textbox", { name: "Justification" }), "Doublon de dbx-fr.");
  const posted = page.waitForResponse((r) => r.url().endsWith("/connections/dbx-de/removal") && r.request().method() === "POST");
  await submit.click();
  expect((await posted).status()).toBe(201);
  const n = await openedProposal(panel);
  await panel.getByRole("link", { name: "Voir la proposition" }).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${ws.id}/propositions\\?n=${n}&status=open&domain=tous$`));
  await expect(page.getByRole("heading", { level: 2, name: "Retrait du point d'accès dbx-de" })).toBeVisible();

  // Proposé, pas fusionné : le point et son token restent.
  expect(pointsOnMain(ws.remote)).toEqual(declared);
  await openConnections(page, ws);
  await expect(rowOf(page, "dbx-de").getByRole("cell", { name: /^Connecté ?· ?session OAuth$/ })).toBeVisible();

  await mergeFromProposals(page, ws, n);
  const after = pointsOnMain(ws.remote);
  expect(Object.keys(after)).toEqual(["dbx-fr"]);
  expect(after["dbx-fr"]).toEqual(declared["dbx-fr"]);

  // Chargement suivant de l'écran : la ligne a disparu, le token est effacé.
  await openConnections(page, ws);
  await expect(table(page).getByRole("row")).toHaveCount(2); // en-tête et dbx-fr
  await expect(editButton(page, "dbx-de")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /· dbx-de$/ })).toHaveCount(0);

  // Le même identifiant, redéclaré à l'identique (même hôte) : jamais connecté.
  const again = await request.post(`${ws.api}/connections`, { data: { access_point: declared["dbx-de"], justification: "Retour de dbx-de." } });
  expect(again.status(), await again.text()).toBe(201);
  const merged = await request.post(`${ws.api}/proposals/${((await again.json()) as { id: number }).id}/merge`);
  expect(merged.ok(), await merged.text()).toBe(true);
  const status = await request.get(`${ws.api}/connections/dbx-de/status`);
  expect(status.ok(), await status.text()).toBe(true);
  expect(((await status.json()) as { my_access: string }).my_access).toBe("never");
  await openConnections(page, ws);
  await expect(rowOf(page, "dbx-de")).toContainText("Jamais connecté");
  await expect(rowOf(page, "dbx-de").getByRole("button", { name: "Se connecter à Databricks · dbx-de" })).toBeVisible();
});

test("[S-0043-04] Sans justification, ni la modification ni le retrait ne partent, au clic comme avec Entrée ou par l'API", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API);
  const state = remoteState(ws.remote);
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/connections(\/[^/]+\/removal)?$/.test(r.url())) sent.push(r.url());
  });
  await openConnections(page, ws);

  // Modifier : un vrai changement, mais une justification vide ou faite d'espaces.
  await editButton(page, "dbx-fr").click();
  const edit = editPanel(page, "dbx-fr");
  await edit.getByRole("combobox", { name: "Entité" }).selectOption({ label: "Groupe" });
  const propose = edit.getByRole("button", { name: "Proposer la modification" });
  await expect(propose).toBeDisabled();
  await typeInto(page, edit.getByRole("textbox", { name: "Justification" }), "   ");
  await expect(propose).toBeDisabled();
  await propose.click({ force: true });
  await edit.getByRole("textbox", { name: "Schéma" }).press("Enter");

  // Retirer : même chose.
  await removeButton(page, "snow-de").click();
  const removal = removalPanel(page, "snow-de");
  await expect(removal).toBeVisible();
  const remove = removal.getByRole("button", { name: "Proposer le retrait" });
  await expect(remove).toBeDisabled();
  await typeInto(page, removal.getByRole("textbox", { name: "Justification" }), "   ");
  await expect(remove).toBeDisabled();
  await remove.click({ force: true });
  await expect(removal.getByText(/Proposition n° \d+ ouverte/)).toHaveCount(0);

  // Par l'API : 422, et aucune branche.
  const declared = await request.post(`${ws.api}/connections`, { data: { access_point: { ...DBX_FR, entity: undefined }, justification: "   " } });
  expect(declared.status(), await declared.text()).toBe(422);
  const removed = await request.post(`${ws.api}/connections/snow-de/removal`, { data: { justification: "   " } });
  expect(removed.status(), await removed.text()).toBe(422);
  const empty = await request.post(`${ws.api}/connections/snow-de/removal`, { data: { justification: "" } });
  expect(empty.status(), await empty.text()).toBe(422);

  expect(sent).toEqual([]);
  expect(remoteState(ws.remote)).toEqual(state);
});

// --- Critère 5 : la comparaison après le retrait ---------------------------------------------

const launchRegion = (page: Page) => page.getByRole("region", { name: "Lancement" });
const variantBlock = (page: Page, entity: string): Locator =>
  launchRegion(page).locator(".launch-variant").filter({ has: page.getByRole("checkbox", { name: new RegExp(entity) }) });
const accessLine = (block: Locator) => block.getByText(/^Point d[’']accès :/);

/** Écran Comparaison : toutes les cases décochées, puis nordis-fr et nordis-de cochées. */
async function chooseFrAndDe(page: Page, root: string) {
  await page.goto(`${root}/comparaison`);
  for (const entity of ["nordis-de", "nordis-es", "nordis-fr"]) {
    await page.getByRole("checkbox", { name: new RegExp(entity) }).uncheck();
  }
  for (const entity of ["nordis-fr", "nordis-de"]) {
    const box = page.getByRole("checkbox", { name: new RegExp(entity) });
    await expect(box, `${entity} comparable`).toBeEnabled();
    await box.check();
  }
}

/** « Retirer » dbx-de depuis l'écran Connexions, puis fusion par le référent. */
async function removeDbxDe(page: Page, ws: { id: string; remote: string; api: string; root: string }) {
  await openConnections(page, ws);
  await removeButton(page, "dbx-de").click();
  const panel = removalPanel(page, "dbx-de");
  await typeInto(page, panel.getByRole("textbox", { name: "Justification" }), "Doublon de dbx-fr.");
  await panel.getByRole("button", { name: "Proposer le retrait" }).click();
  const n = await openedProposal(panel);
  await mergeFromProposals(page, ws, n);
  expect(Object.keys(pointsOnMain(ws.remote))).not.toContain("dbx-de");
}

async function preview(request: APIRequestContext, api: string, variants: string[]) {
  return request.post(`${api}/comparisons/preview`, { data: { kpi_id: "revenu-net", variants, scope_id: "fy2026-mois-entite" } });
}

test("[S-0043-05] Après le retrait de dbx-de, nordis-de prend le point « Groupe » dans le panneau de lancement", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API, declare([
    { from: "dbx-fr", id: "dbx-fr", entity: "nordis-fr" },
    { from: "dbx-fr", id: "dbx-de", entity: "nordis-de" },
    { from: "dbx-fr", id: "dbx-groupe" },
  ]));
  await chooseFrAndDe(page, ws.root);
  await expect(accessLine(variantBlock(page, "nordis-de"))).toHaveText(/^Point d[’']accès : dbx-de$/);

  await removeDbxDe(page, ws);
  await chooseFrAndDe(page, ws.root);
  await expect(accessLine(variantBlock(page, "nordis-fr"))).toHaveText(/^Point d[’']accès : dbx-fr$/);
  await expect(accessLine(variantBlock(page, "nordis-de"))).toHaveText(/^Point d[’']accès : dbx-groupe · Groupe$/);
  expect(await seriousViolations(page)).toEqual([]);
  const response = await preview(request, ws.api, ["nordis-de"]);
  expect(response.status(), await response.text()).toBe(200);
});

test("[S-0043-05] Après le retrait de dbx-de, sans point « Groupe », nordis-de est « Non comparable » (no_access_point)", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API, declare([
    { from: "dbx-fr", id: "dbx-fr", entity: "nordis-fr" },
    { from: "dbx-fr", id: "dbx-de", entity: "nordis-de" },
  ]));
  await chooseFrAndDe(page, ws.root);
  await expect(accessLine(variantBlock(page, "nordis-de"))).toHaveText(/^Point d[’']accès : dbx-de$/);

  await removeDbxDe(page, ws);
  await page.goto(`${ws.root}/comparaison`);
  const box = page.getByRole("checkbox", { name: /nordis-de/ });
  await expect(box).toBeDisabled();
  await expect(box).not.toBeChecked();
  const reason = variantBlock(page, "nordis-de").getByText(/^Non comparable :/);
  await expect(reason).toBeVisible();
  await expect(reason).toContainText("nordis-de");
  await expect(reason).toContainText(/point « Groupe »/);
  await expect(accessLine(variantBlock(page, "nordis-de"))).toHaveCount(0);
  await expect(accessLine(variantBlock(page, "nordis-fr"))).toHaveText(/^Point d[’']accès : dbx-fr$/);
  const response = await preview(request, ws.api, ["nordis-de"]);
  expect(response.status()).toBe(422);
  expect(((await response.json()) as { detail: { code: string } }).detail.code).toBe("no_access_point");
});
