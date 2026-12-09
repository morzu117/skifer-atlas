import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { ENTRA_TOKENS, FAKE_ENTRA } from "./demo";
import { seriousViolations } from "./demo";
import { AUTH_API, isolatedDemo, python, relay } from "./isolation";
import {
  editButton, editPanel, mergeFromProposals, openConnections as reopen, openedProposal, pointsOnMain, REMOVAL_TEXT, removalPanel,
  removeButton, rowOf,
} from "./modifier-point.gestes";

// Gestes communs aux parcours Microsoft Fabric de l'écran Connexions (plan 0046, point 3 ;
// ADR 0094), sous Chromium et sous WebKit. Chaque test travaille sur sa propre copie de
// Groupe Nordis, sur le serveur de julien.h (référent de l'espace, 8793, coffre en mémoire,
// dossier de données temporaire) : Fabric y est autorisé par la gouvernance. Ce serveur envoie
// l'OAuth Microsoft au faux Entra (8788, ATLAS_ENTRA_URL, boucle locale seulement) ; le retour
// arrive sur 127.0.0.1:8020, comme pour Databricks et BigQuery. Aucune requête ne part vers
// Microsoft : le serveur SQL déclaré n'est jamais contacté, car aucun parcours ne clique
// « Tester » (le connecteur TDS est couvert côté core).

export const TENANT = "4f1c2d3e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
export const CLIENT = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
export const SERVER = "atlas-e2e.datawarehouse.fabric.microsoft.com";
export const HOST = `https://${SERVER}`;
export const DATABASE = "nordis_es";
export const SCHEMA = "finance";
export const POINT = {
  id: "fab-fr", platform: "fabric", host: HOST, database: DATABASE, schema: SCHEMA,
  tenant_id: TENANT, oauth_client_id: CLIENT, entity: "nordis-fr", owner: "julien.h", freshness: "Quotidienne · 07:00",
};
export type Point = Partial<typeof POINT> & { id: string };
/** Un second point Fabric, « Groupe » (sans entité), sur une autre base. */
export const GROUPE: Point = { ...POINT, id: "fab-groupe", database: "nordis_groupe", schema: "finance_groupe", entity: undefined };

export const SCOPE = "https://database.windows.net/user_impersonation offline_access";
export const panel = (page: Page) => page.getByRole("complementary", { name: "Nouveau point d'accès" });
/** Le bouton du panneau « Nouveau point d'accès ». */
export const connectButton = (scope: Locator) => scope.getByRole("button", { name: "Se connecter avec Microsoft", exact: true });
/** Le bouton d'une ligne : libellé « Se connecter avec Microsoft », nom accessible qui nomme le
 * point (ADR 0020 ; guide 10.6, « Fabric dans Connexions »). */
export const rowConnect = (row: Locator, id: string) => row.getByRole("button", { name: `Se connecter avec Microsoft · ${id}`, exact: true });
/** Après expiration, la ligne propose « Reconnecter » (guide 10.6). */
export const rowReconnect = (row: Locator, id: string) => row.getByRole("button", { name: `Reconnecter Microsoft Fabric · ${id}`, exact: true });
export const connectedCell = (row: Locator) => row.getByRole("cell", { name: /^Connecté\s*·\s*session OAuth$/ });
export const neverCell = (row: Locator) => row.getByRole("cell", { name: "Jamais connecté" });

/** Les refus Entra du mode opératoire (docs/guides/fabric-mode-operatoire.md, section 6) :
 * message renvoyé par Entra et étape du mode opératoire attendue à l'écran. */
export const REFUSALS = [
  { code: "650052", step: "Étape 3", raw: "AADSTS650052: The app is trying to access a service '022907d3-0f1b-48f7-badc-1ba6abab6d66'(Azure SQL Database) that your organization lacks a service principal for." },
  { code: "500113", step: "Étape 2.2", raw: "AADSTS500113: No reply address is registered for the application." },
  { code: "7000218", step: "Étape 2.3", raw: "AADSTS7000218: The request body must contain the following parameter: 'client_assertion' or 'client_secret'." },
  { code: "65001", step: "Étape 2.5", raw: "AADSTS65001: The user or administrator has not consented to use the application." },
  { code: "700016", step: "Étape 2.6", raw: "AADSTS700016: Application with identifier was not found in the directory." },
] as const;

const DECLARE = `import json,sys,yaml
from pathlib import Path
root=Path(sys.argv[1])
g=root/'governance.yaml'; d=yaml.safe_load(g.read_text())
if 'fabric' not in d['allowed_platforms']: d['allowed_platforms'].append('fabric')
g.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False))
a=root/'access_points.yaml'; p=yaml.safe_load(a.read_text())
wanted=json.loads(sys.argv[2]); ids={w['id'] for w in wanted}
p['access_points']=[x for x in p['access_points'] if x['id'] not in ids]+wanted
a.write_text(yaml.safe_dump(p,allow_unicode=True,sort_keys=False))`;

/** Espace isolé où Fabric est autorisé, avec les points `points` déclarés (aucun par défaut). */
export async function fabricSpace(page: Page, request: APIRequestContext, points: Point[] = []) {
  const ws = await isolatedDemo(request, AUTH_API, (work) => { python(DECLARE, work, JSON.stringify(points)); });
  await relay(page, AUTH_API);
  return ws;
}

export async function openConnections(page: Page, request: APIRequestContext, points: Point[] = []) {
  const ws = await fabricSpace(page, request, points);
  await page.goto(`${ws.root}/connexions`);
  await expect(page.getByRole("heading", { level: 1, name: "Mes connexions" })).toBeVisible();
  await expect(page.getByRole("table", { name: "Points d'accès de l'espace" })).toBeVisible();
  return ws;
}

/** Pilote le faux Entra : `error` est le message rendu par l'autorisation, `expires_in` la durée
 * du jeton délivré, `refuse_refresh` refuse le rafraîchissement ; sans argument, il accepte tout. */
export async function configure(request: APIRequestContext, data: { error?: string; expires_in?: number; refuse_refresh?: boolean } = {}) {
  expect((await request.post(`${FAKE_ENTRA}/__test__/configure`, { data })).ok()).toBe(true);
}

/** Lance le geste qui ouvre la page d'autorisation du faux Entra, comme le navigateur du
 * système, et rend l'adresse demandée à Entra une fois le retour local affiché. */
export async function authorizeIn(page: Page, gesture: () => Promise<void>, outcome = /Connexion réussie/) {
  const asked: URL[] = [];
  const listen = (r: { url: () => string }) => { if (r.url().startsWith(FAKE_ENTRA)) asked.push(new URL(r.url())); };
  page.context().on("request", listen);
  const opened = page.waitForEvent("popup");
  await gesture();
  const popup = await opened;
  await expect(popup.getByText(outcome)).toBeVisible();
  const returned = popup.url();
  await popup.close();
  page.context().off("request", listen);
  expect(asked.length).toBeGreaterThan(0);
  return { authorize: asked[0]!, returned };
}

/** L'adresse d'autorisation Entra (ADR 0094 ; plan 0046, point 3) : tenant déclaré, client
 * public avec PKCE S256, portée Azure SQL, sélection du compte, retour local ; aucun secret. */
export function expectEntraAuthorize(url: URL, tenant = TENANT, client = CLIENT) {
  expect(url.pathname).toBe(`/${tenant}/oauth2/v2.0/authorize`);
  const query = Object.fromEntries(url.searchParams);
  expect(query).toMatchObject({
    client_id: client, response_type: "code", redirect_uri: "http://localhost:8020",
    scope: SCOPE, prompt: "select_account", code_challenge_method: "S256",
  });
  expect(query.code_challenge).toBeTruthy();
  expect(query).not.toHaveProperty("client_secret");
}

/** Corps des réponses reçues par la page (API d'Atlas relayée) : aucun ne doit porter un jeton. */
export function watchResponses(page: Page) {
  const bodies: Promise<string>[] = [];
  page.on("response", (response) => {
    bodies.push(response.text().catch(() => ""));
  });
  return {
    async expectNoToken() {
      const seen = (await Promise.all(bodies)).join("\n");
      for (const token of ENTRA_TOKENS) expect(seen).not.toContain(token);
    },
  };
}

/** Aucun jeton dans la page, ses champs ou son stockage, et aucun champ pour en saisir un. */
export async function expectNoToken(page: Page) {
  const seen = await page.evaluate(() => [
    document.documentElement.outerHTML,
    ...[...document.querySelectorAll("input, textarea")].map((field) => (field as HTMLInputElement).value),
    JSON.stringify(localStorage), JSON.stringify(sessionStorage),
  ].join("\n"));
  for (const token of ENTRA_TOKENS) expect(seen).not.toContain(token);
  // Guide 10.6 : jamais de champ pour saisir un token ; Fabric n'a pas de secret (ADR 0094).
  await expect(page.getByRole("textbox", { name: /token|jeton|secret/i })).toHaveCount(0);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
}

/** Saisie au clavier, comme une personne : clic dans le champ, puis frappe. */
export async function typeInto(page: Page, field: Locator, text: string) {
  await field.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  if (text) await page.keyboard.type(text);
  await expect(field).toHaveValue(text);
}

/** Les champs du panneau Fabric, par leur nom accessible (« requis » suit le libellé). */
export function fabricFields(scope: Locator) {
  return {
    platform: scope.getByRole("combobox", { name: /^Plateforme/ }),
    entity: scope.getByRole("combobox", { name: "Entité" }),
    id: scope.getByRole("textbox", { name: "Identifiant", exact: true }),
    server: scope.getByRole("textbox", { name: /^Serveur SQL/ }),
    database: scope.getByRole("textbox", { name: /^Base/ }),
    schema: scope.getByRole("textbox", { name: /^Schéma/ }),
    tenant: scope.getByRole("textbox", { name: /^ID de l'annuaire \(locataire\)/ }),
    client: scope.getByRole("textbox", { name: /^ID d'application \(client\)/ }),
    justification: scope.getByRole("textbox", { name: "Justification" }),
  };
}

/** Choisit Microsoft Fabric dans le panneau « Nouveau point d'accès », puis l'entité. */
export async function chooseFabric(page: Page, entity: string | null) {
  const form = panel(page);
  const fields = fabricFields(form);
  await fields.platform.selectOption({ label: "Microsoft Fabric" });
  await expect(fields.server).toBeVisible();
  if (entity === null) await fields.entity.selectOption({ label: "Groupe" });
  else await fields.entity.selectOption(entity);
  return { form, fields };
}

/** Remplit les champs Fabric au clavier (valeurs valides par défaut). */
export async function fillFabric(page: Page, fields: ReturnType<typeof fabricFields>, values: Partial<Record<"server" | "database" | "schema" | "tenant" | "client", string>> = {}) {
  const wanted = { server: SERVER, database: DATABASE, schema: SCHEMA, tenant: TENANT, client: CLIENT, ...values };
  for (const key of ["server", "database", "schema", "tenant", "client"] as const) await typeInto(page, fields[key], wanted[key]);
}

/** Plan 0043 appliqué à Fabric (guide 10.6 : « Modification et retrait suivent le même parcours
 * que les autres points ») : « Modifier » fab-fr, panneau pré-rempli avec les champs Fabric,
 * GUID cassé refusé, base changée au clavier, proposée puis fusionnée par julien.h ; puis
 * « Retirer », justification, proposition fusionnée, ligne disparue. */
export async function editThenRemove(page: Page, request: APIRequestContext) {
  const ws = await openConnections(page, request, [POINT]);
  await expect(editButton(page, "fab-fr")).toBeVisible();
  await expect(removeButton(page, "fab-fr")).toBeVisible();
  const before = pointsOnMain(ws.remote);
  expect(before["fab-fr"]).toEqual(POINT);

  await editButton(page, "fab-fr").click();
  const edit = editPanel(page, "fab-fr");
  const fields = fabricFields(edit);
  await expect(fields.platform).toHaveValue("fabric");
  await expect(fields.platform).toBeDisabled();
  await expect(fields.id).toHaveValue("fab-fr");
  await expect(fields.id).not.toBeEditable();
  await expect(fields.server).toHaveValue(HOST);
  await expect(fields.database).toHaveValue(DATABASE);
  await expect(fields.schema).toHaveValue(SCHEMA);
  await expect(fields.tenant).toHaveValue(TENANT);
  await expect(fields.client).toHaveValue(CLIENT);
  await expect(fields.entity).toHaveValue("nordis-fr");
  const submit = edit.getByRole("button", { name: "Proposer la modification" });
  await typeInto(page, fields.justification, "Le Warehouse remplace le Lakehouse.");
  await expect(submit).toBeDisabled(); // rien n'a changé
  expect(await seriousViolations(page)).toEqual([]);

  // Un GUID cassé bloque la modification, comme à la déclaration.
  await typeInto(page, fields.client, "pas-un-guid");
  await expect(fields.client).toHaveAccessibleDescription("Format GUID attendu.");
  await expect(submit).toBeDisabled();
  await typeInto(page, fields.client, CLIENT);
  await expect(submit).toBeDisabled();

  await typeInto(page, fields.database, "nordis_wh");
  await expect(submit).toBeEnabled();
  await submit.click();
  const edited = await openedProposal(edit);
  expect(pointsOnMain(ws.remote)).toEqual(before); // proposée, pas fusionnée
  await mergeFromProposals(page, ws, edited);
  expect(pointsOnMain(ws.remote)["fab-fr"]).toEqual({ ...POINT, database: "nordis_wh" });

  await reopen(page, ws);
  await expect(rowOf(page, "fab-fr")).toContainText("nordis-fr · OAuth Entra");
  await removeButton(page, "fab-fr").click();
  const removal = removalPanel(page, "fab-fr");
  await expect(removal).toContainText(REMOVAL_TEXT);
  const confirm = removal.getByRole("button", { name: "Proposer le retrait" });
  await expect(confirm).toBeDisabled();
  expect(await seriousViolations(page)).toEqual([]);
  await typeInto(page, removal.getByRole("textbox", { name: "Justification" }), "Fabric n'est plus utilisé par nordis-fr.");
  await confirm.click();
  const removed = await openedProposal(removal);
  await mergeFromProposals(page, ws, removed);
  expect(pointsOnMain(ws.remote)["fab-fr"]).toBeUndefined();
  await reopen(page, ws);
  await expect(rowOf(page, "fab-fr")).toHaveCount(0);
  await expect(page.getByRole("table", { name: "Points d'accès de l'espace" }).getByRole("row").filter({ hasText: "OAuth Entra" })).toHaveCount(0);
}
