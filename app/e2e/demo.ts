import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext, Page } from "@playwright/test";

// Outils communs aux tests de bout en bout : dépôt de démonstration, accessibilité.

export const API = "http://127.0.0.1:8799";
const SCRIPT = fileURLToPath(new URL("../../examples/depot-nordis.sh", import.meta.url));
const PROPOSALS = fileURLToPath(new URL("../../examples/propositions-nordis.py", import.meta.url));
const ACCESS_POINTS = fileURLToPath(new URL("../../examples/points-acces-nordis.py", import.meta.url));
const CORE = fileURLToPath(new URL("../../core", import.meta.url));

/** Faux Databricks lancé par playwright.config.ts (core/tests/connections/fake_databricks.py). */
export const FAKE_DATABRICKS = "http://127.0.0.1:8796";
/** Faux compte Snowflake lancé par playwright.config.ts (core/tests/connections/fake_snowflake.py) :
 * SSO automatique pour tout identifiant, clé de démonstration de `svc_es` au chemin ci-dessous. */
export const FAKE_SNOWFLAKE = "http://127.0.0.1:8794";
/** Faux BigQuery lancé par playwright.config.ts (core/tests/connections/fake_bigquery.py) :
 * pages OAuth de Google sur le même hôte, secret du client attendu ci-dessous. */
export const FAKE_BIGQUERY = "http://127.0.0.1:8789";
export const BIGQUERY_CLIENT_SECRET = "secret-client";
/** Faux Entra ID lancé par playwright.config.ts (core/tests/connections/fake_entra.py) : le
 * serveur 8793 y envoie l'OAuth Microsoft de Fabric (ATLAS_ENTRA_URL). Jetons délivrés ci-dessous. */
export const FAKE_ENTRA = "http://127.0.0.1:8788";
export const ENTRA_TOKENS = ["access-fake", "refresh-fake"];
export const SNOWFLAKE_KEY = join(process.env.ATLAS_E2E_DATA ?? "", "cles-snowflake", "svc_es.p8");
export const SNOWFLAKE_PASSPHRASE = "demo-snowflake";

/** Le dépôt de démonstration et l'historique de Revenu net, en dépôt nu « distant »
 * (examples/depot-nordis.sh), avec ses cinq propositions ouvertes
 * (examples/propositions-nordis.py) et ses trois points d'accès, dbx-fr sur le faux
 * Databricks, snow-de et snow-es sur le faux Snowflake (examples/points-acces-nordis.py). */
let template: string | undefined;
export function prepareDemo(): void {
  if (!template) {
    template = mkdtempSync(join(tmpdir(), "atlas-demo-template-"));
    execFileSync("bash", [SCRIPT, template]);
    const remote = join(template, "distant.git");
    execFileSync("uv", ["run", "--project", CORE, "python", PROPOSALS, remote]);
    execFileSync("uv", ["run", "--project", CORE, "python", ACCESS_POINTS, remote, FAKE_DATABRICKS, FAKE_SNOWFLAKE]);
    const cleanup = template;
    process.once("exit", () => rmSync(cleanup, { recursive: true, force: true }));
  }
}
export function demoRemote(): string {
  prepareDemo();
  // Chaque appel reçoit une copie indépendante, y compris les refs Git modifiables.
  const root = mkdtempSync(join(tmpdir(), "atlas-demo-"));
  cpSync(join(template!, "distant.git"), join(root, "distant.git"), { recursive: true });
  return join(root, "distant.git");
}

/** Groupe Nordis au registre du serveur, rejoint ici s'il ne l'est pas déjà. */
export async function ensureNordis(request: APIRequestContext) {
  const listed = (await (await request.get(`${API}/api/workspaces`)).json()) as { id: string }[];
  if (listed.some((ws) => ws.id === "groupe-nordis")) return;
  const joined = await request.post(`${API}/api/workspaces/join`, { data: { remote_url: demoRemote() } });
  if (!joined.ok()) throw new Error(await joined.text());
}

/** Violations axe sérieuses ou critiques, contraste compris (ADR 0014). */
export async function seriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  return violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({ id: v.id, nodes: v.nodes.map((node) => node.html) }));
}
