import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { BIGQUERY_CLIENT_SECRET, FAKE_BIGQUERY } from "./demo";
import { AUTH_API, git, isolatedDemo, python, relay } from "./isolation";

// Gestes communs aux parcours BigQuery (plan 0037, point 3), sous Chromium et sous WebKit.
// Chaque test travaille sur sa propre copie de Groupe Nordis, sur le serveur de julien.h
// (référent de l'espace, 8793, coffre en mémoire) : BigQuery y est autorisé et un point
// d'accès y pointe vers le faux BigQuery (8789), qui sert aussi les pages OAuth de Google.
// Le retour OAuth arrive sur 127.0.0.1:8020, comme pour Databricks.

export const SECRET = BIGQUERY_CLIENT_SECRET;
export const CLIENT = "atlas-e2e.apps.googleusercontent.com";
export const DATASET = "finance_bq";
export const POINT = {
  id: "bq-groupe", platform: "bigquery", host: FAKE_BIGQUERY, project: "nordis-finance", location: "EU",
  oauth_client_id: CLIENT, schema: DATASET, owner: "julien.h", freshness: "Quotidienne · 07:00",
};
export type Point = Partial<typeof POINT> & { id: string; entity?: string };

export const row = (page: Page, dataset = DATASET) => page.getByRole("row").filter({ hasText: dataset });
export const secretField = (page: Page) => page.getByLabel("Secret du client OAuth");
export const connected = (page: Page, dataset = DATASET) => row(page, dataset).getByRole("cell", { name: /^Connecté\s*·\s*session OAuth$/ });

const DECLARE = `import json,sys,yaml
from pathlib import Path
root=Path(sys.argv[1])
g=root/'governance.yaml'; d=yaml.safe_load(g.read_text())
if 'bigquery' not in d['allowed_platforms']: d['allowed_platforms'].append('bigquery')
g.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False))
a=root/'access_points.yaml'; p=yaml.safe_load(a.read_text())
wanted=json.loads(sys.argv[2]); ids={w['id'] for w in wanted}
p['access_points']=[x for x in p['access_points'] if x['id'] not in ids]+wanted
a.write_text(yaml.safe_dump(p,allow_unicode=True,sort_keys=False))`;

/** BigQuery autorisé par la gouvernance, et les points donnés déclarés (ou remplacés). */
export function declare(work: string, points: Point[]) {
  python(DECLARE, work, JSON.stringify(points));
}

/** Le référent change la déclaration d'un espace déjà rejoint : commit, push, synchronisation. */
export async function redeclare(request: APIRequestContext, ws: { work: string; api: string }, points: Point[]) {
  declare(ws.work, points);
  git(ws.work, "add", "."); git(ws.work, "commit", "-qm", "Points BigQuery modifiés"); git(ws.work, "push", "origin", "main");
  expect((await request.post(`${ws.api}/sync`)).ok()).toBe(true);
}

/** Espace isolé où BigQuery est autorisé et `points` déclarés ; `more` retouche le clone avant sa publication. */
export async function bigQuerySpace(page: Page, request: APIRequestContext, points: Point[] = [POINT], more?: (work: string) => void) {
  const ws = await isolatedDemo(request, AUTH_API, (work) => { declare(work, points); more?.(work); });
  await relay(page, AUTH_API);
  return ws;
}

export async function openConnections(page: Page, request: APIRequestContext, points: Point[] = [POINT]) {
  const ws = await bigQuerySpace(page, request, points);
  await page.goto(`${ws.root}/connexions`);
  await expect(page.getByRole("heading", { level: 1, name: "Mes connexions" })).toBeVisible();
  return ws;
}

/** Pilote le faux BigQuery (jeton expiré, rafraîchissement refusé) ; sans argument, le remet à zéro. */
export async function configure(request: APIRequestContext, data = {}) {
  expect((await request.post(`${FAKE_BIGQUERY}/__test__/configure`, { data })).ok()).toBe(true);
}

/** Lance le geste qui ouvre la page d'autorisation du faux Google, comme le navigateur du
 * système, et rend cette fenêtre une fois le retour local affiché (réussite ou échec). */
export async function authorizeIn(page: Page, gesture: () => Promise<void>, outcome = /Connexion réussie/) {
  const opened = page.waitForEvent("popup");
  await gesture();
  const popup = await opened;
  await expect(popup.getByText(outcome)).toBeVisible();
  const url = popup.url();
  await popup.close();
  return url;
}

/** Corps des demandes d'autorisation envoyées par l'écran, dans l'ordre, et toute autre
 * requête qui porterait la valeur `secret` (aucune n'est attendue). */
export function watchSecret(page: Page, secret: string) {
  const seen = { authorizations: [] as unknown[], leaks: [] as string[] };
  page.on("request", (r) => {
    const authorize = r.method() === "POST" && /\/authorize$/.test(new URL(r.url()).pathname);
    if (authorize) seen.authorizations.push(JSON.parse(r.postData() ?? "{}"));
    if (r.url().includes(secret) || (!authorize && (r.postData() ?? "").includes(secret))) seen.leaks.push(`${r.method()} ${r.url()}`);
  });
  return seen;
}

/** Ni le secret du client, ni jeton d'accès ou de rafraîchissement, dans la page ou son stockage. */
export async function expectNoSecret(page: Page, ...secrets: string[]) {
  const seen = await page.evaluate(() => [
    document.documentElement.outerHTML,
    ...[...document.querySelectorAll("input, textarea")].map((field) => (field as HTMLInputElement).value),
    JSON.stringify(localStorage), JSON.stringify(sessionStorage),
  ].join("\n"));
  for (const secret of [SECRET, ...secrets]) expect(seen).not.toContain(secret);
  expect(seen).not.toMatch(/\b(access|refresh)-\d+\b/);
}
