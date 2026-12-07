import { connect } from "node:net";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { FAKE_DATABRICKS } from "./demo";
import { git, python } from "./isolation";

// Gestes communs du plan 0043 (modifier ou retirer un point d'accès, ADR 0091), sous Chromium
// et sous WebKit. Chaque test a sa copie isolée de Groupe Nordis sur le serveur de julien.h
// (8793, AUTH_API), seul référent de l'espace : il propose, puis fusionne seul depuis l'écran
// Propositions (« Fusionnée sans revue »), comme le fait examples/points-acces-nordis.py.
// Les points déclarés sont des copies de dbx-fr (faux Databricks, 8796), avec ou sans entité.

export type Declared = { from: string; id: string; entity?: string };
type Ws = { id: string; remote: string; api: string; root: string };

/** Retouche du clone avant publication : `access_points.yaml` ne déclare que `points`, copiés
 * des points de la démo (`from`), renommés, avec l'entité donnée ou sans entité (« Groupe »). */
export function declare(points: Declared[]) {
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

/** `access_points.yaml` sur la branche principale du dépôt distant : les points, par identifiant. */
export function pointsOnMain(remote: string): Record<string, Record<string, unknown>> {
  const text = git(remote, "show", "main:access_points.yaml");
  const parsed = JSON.parse(python("import sys,json,yaml; print(json.dumps(yaml.safe_load(sys.argv[1])))", text)) as { access_points: Record<string, unknown>[] };
  return Object.fromEntries(parsed.access_points.map((point) => [point.id as string, point]));
}

/** Les branches du dépôt distant et la tête de main : rien ne doit bouger sans proposition. */
export function remoteState(remote: string) {
  return { main: git(remote, "rev-parse", "main"), branches: git(remote, "for-each-ref", "--format=%(refname)", "refs/heads").split("\n").sort() };
}

export const table = (page: Page) => page.getByRole("table", { name: "Points d'accès de l'espace" });
export const editButton = (page: Page, id: string) => page.getByRole("button", { name: `Modifier le point d'accès ${id}`, exact: true });
export const removeButton = (page: Page, id: string) => page.getByRole("button", { name: `Retirer le point d'accès ${id}`, exact: true });
/** La ligne d'un point d'accès, reconnue par son action « Modifier ». */
export const rowOf = (page: Page, id: string) => table(page).getByRole("row").filter({ has: editButton(page, id) });
/** Le panneau « Modifier le point d'accès <id> », nommé par son titre. */
export const editPanel = (page: Page, id: string) => page.getByRole("complementary", { name: `Modifier le point d'accès ${id}` });
/** Le panneau de confirmation du retrait, reconnu par son titre. */
export const removalPanel = (page: Page, id: string) =>
  page.getByRole("complementary").filter({ has: page.getByRole("heading", { name: `Retirer le point d'accès ${id} ?`, exact: true }) });
export const REMOVAL_TEXT = "Une proposition retire ce point d'accès. Les tokens rangés sur ce poste seront effacés une fois la proposition fusionnée.";

/** Charge l'écran Connexions. Déjà affiché, il est rechargé : une navigation vers la même
 * adresse (même fragment) ne relit rien. */
export async function openConnections(page: Page, ws: Ws) {
  if (page.url().endsWith(`${ws.root.slice(1)}/connexions`)) await page.reload();
  else await page.goto(`${ws.root}/connexions`);
  await expect(page.getByRole("heading", { level: 1, name: "Mes connexions" })).toBeVisible();
  await expect(table(page)).toBeVisible();
}

/** Saisie au clavier, comme une personne : clic dans le champ, puis frappe. */
export async function typeInto(page: Page, field: Locator, text: string) {
  await field.click();
  await page.keyboard.type(text);
  await expect(field).toHaveValue(text);
}

/** Le numéro de la proposition annoncée par le panneau (« Proposition n° X ouverte. »). */
export async function openedProposal(panel: Locator): Promise<number> {
  const status = panel.getByText(/^Proposition n° \d+ ouverte\./);
  await expect(status).toBeVisible();
  await expect(panel.getByRole("link", { name: "Voir la proposition" })).toBeVisible();
  return Number((await status.innerText()).match(/n° (\d+)/)![1]);
}

/** julien.h, seul référent de l'espace, fusionne la proposition depuis l'écran Propositions. */
export async function mergeFromProposals(page: Page, ws: Ws, n: number) {
  await page.goto(`${ws.root}/propositions?domain=tous&n=${n}`);
  await page.getByRole("button", { name: "Fusionner", exact: true }).click();
  await expect(page.getByText(`Proposition n° ${n} fusionnée`)).toBeVisible();
}

/** Port du retour OAuth des points d'accès Databricks (playwright.config.ts). */
const OAUTH_PORT = 8020;
const listening = (port: number) => new Promise<boolean>((resolve) => {
  const socket = connect(port, "127.0.0.1");
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("error", () => resolve(false));
});
/** Issue #261 : le retour OAuth se ferme en tâche de fond après le succès ; attendre sa libération. */
export async function oauthPortFreed() {
  await expect.poll(() => listening(OAUTH_PORT), { timeout: 15_000 }).toBe(false);
}

/** « Se connecter » sur la ligne du point, OAuth du faux Databricks dans la fenêtre ouverte. */
export async function connectRow(page: Page, id: string) {
  const row = rowOf(page, id);
  const popup = page.waitForEvent("popup");
  await row.getByRole("button", { name: `Se connecter à Databricks · ${id}` }).click();
  const window = await popup;
  await expect(window.getByText(/Connexion réussie/)).toBeVisible();
  await window.close();
  await expect(row.getByRole("cell", { name: /^Connecté ?· ?session OAuth$/ })).toBeVisible();
  await oauthPortFreed();
}

/** Les entités de l'espace, telles que l'API les donne à l'écran. */
export async function entitiesOf(request: APIRequestContext, ws: Ws): Promise<string[]> {
  const response = await request.get(ws.api);
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { entities: string[] }).entities;
}

/** dbx-fr de la démo, tel que examples/points-acces-nordis.py le déclare. */
export const DBX_FR = {
  id: "dbx-fr", platform: "databricks", host: FAKE_DATABRICKS, warehouse_id: "abc123",
  schema: "gold.finance", entity: "nordis-fr", owner: "claire.m", freshness: "Quotidienne · 06:10",
};

/** Critère 1 : « Modifier » sur dbx-fr, panneau pré-rempli et figé, entité « Groupe »,
 * justification au clavier, « Proposer la modification », puis fusion par le référent. */
export async function editDbxFrToGroupe(page: Page, request: APIRequestContext, ws: Ws) {
  const before = pointsOnMain(ws.remote);
  expect(before["dbx-fr"]).toEqual(DBX_FR);
  const state = remoteState(ws.remote);
  await openConnections(page, ws);
  await expect(rowOf(page, "dbx-fr")).toContainText("nordis-fr · OAuth");
  await editButton(page, "dbx-fr").click();

  const panel = editPanel(page, "dbx-fr");
  await expect(panel.getByRole("heading", { name: "Modifier le point d'accès dbx-fr" })).toBeVisible();
  await expect(page.getByRole("complementary", { name: "Nouveau point d'accès" })).toHaveCount(0);
  // Pré-rempli avec les valeurs déclarées ; identifiant et plateforme en lecture seule.
  const platform = panel.getByRole("combobox", { name: /Plateforme/ });
  await expect(platform).toHaveValue("databricks");
  await expect(platform).toBeDisabled();
  const id = panel.getByRole("textbox", { name: "Identifiant" });
  await expect(id).toHaveValue("dbx-fr");
  await expect(id).not.toBeEditable();
  await expect(panel.getByRole("textbox", { name: "Hôte" })).toHaveValue(FAKE_DATABRICKS);
  await expect(panel.getByRole("textbox", { name: "SQL warehouse" })).toHaveValue("abc123");
  await expect(panel.getByRole("textbox", { name: "Schéma" })).toHaveValue("gold.finance");
  await expect(panel.getByRole("textbox", { name: "Fraîcheur" })).toHaveValue("Quotidienne · 06:10");
  const entity = panel.getByRole("combobox", { name: "Entité" });
  await expect(entity).toHaveValue("nordis-fr");
  // L'entité propose « Groupe » et les entités de l'espace.
  const expected = [...(await entitiesOf(request, ws)), "Groupe"].sort();
  expect((await entity.locator("option").allInnerTexts()).map((t) => t.trim()).sort()).toEqual(expected);

  const submit = panel.getByRole("button", { name: "Proposer la modification" });
  await expect(submit).toBeDisabled();
  await entity.selectOption({ label: "Groupe" });
  await expect(entity).toHaveValue("");
  await expect(submit).toBeDisabled(); // justification obligatoire
  await typeInto(page, panel.getByRole("textbox", { name: "Justification" }), "dbx-fr sert toutes les entités.");
  await expect(submit).toBeEnabled();
  const posted = page.waitForResponse((r) => r.url().endsWith(`/workspaces/${ws.id}/connections`) && r.request().method() === "POST");
  await submit.click();
  const response = await posted;
  expect(response.status(), await response.text()).toBe(201);
  const n = await openedProposal(panel);

  // Proposée, pas fusionnée : main n'a pas bougé, la ligne garde son entité.
  expect(pointsOnMain(ws.remote)).toEqual(before);
  const proposed = remoteState(ws.remote);
  expect(proposed.main).toBe(state.main);
  expect(proposed.branches.filter((b) => !state.branches.includes(b))).toHaveLength(1);
  await expect(rowOf(page, "dbx-fr")).toContainText("nordis-fr · OAuth");

  await mergeFromProposals(page, ws, n);
  const after = pointsOnMain(ws.remote);
  const { entity: _dropped, ...rest } = DBX_FR;
  expect(after["dbx-fr"]).toEqual(rest);
  expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());

  await openConnections(page, ws);
  const row = rowOf(page, "dbx-fr");
  await expect(row).toContainText("Groupe · OAuth");
  await expect(row).not.toContainText("nordis-fr");
  return n;
}
