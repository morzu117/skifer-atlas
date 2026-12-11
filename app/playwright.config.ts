import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { assertPortsFree } from "./e2e/ports";

// Bout en bout : l'app Vite contre un vrai serveur Python, sur un dossier de données
// temporaire. Le dossier est créé une fois par le lanceur ; les workers en héritent. Le
// lanceur vérifie d'abord que les ports fixes sont libres : sinon, un message les nomme
// avec le processus qui les tient, au lieu d'un serveur qui ne démarre pas.
if (!process.env.ATLAS_E2E_DATA) assertPortsFree();
process.env.ATLAS_E2E_DATA ??= mkdtempSync(join(tmpdir(), "atlas-e2e-"));
// Les scénarios utilisent des dépôts locaux isolés ; le produit les refuse par défaut.
process.env.ATLAS_ALLOW_LOCAL_GIT = "1";
const API_PORT = 8799;
// Dépôts nus qui tiennent lieu de `https://github.com/e2e-atlas/<nom>.git` (plan 0033).
const GITHUB_REPOSITORIES = join(process.env.ATLAS_E2E_DATA, "depots-github");
// Comparaisons chiffrées en local dans DuckDB, sans plateforme (plan 0009).
const COMPARE_DATA = fileURLToPath(new URL("../core/tests/fixtures/compare/revenu-net", import.meta.url));

// Trois comptes de plus, pour les propositions (plan 0014) et l'administration (0017) : un
// serveur par compte, comme un poste par personne, chacun sur son propre dossier de données.
const REVIEWERS = [
  { account: "claire.m", port: 8798 }, // référente Finance
  { account: "marc.d", port: 8797 }, // validateur Finance
  { account: "julien.h", port: 8795 }, // référent de l'espace, pour l'administration (plan 0017)
];

export default defineConfig({
  testDir: "e2e",
  workers: 1,
  fullyParallel: false,
  // La suite complète dure environ 16 min : une série d'échecs lents (worker recréé après
  // chacun) ne doit pas la faire tourner des heures en tenant le verrou des ports fixes.
  globalTimeout: 45 * 60_000,
  reporter: "list",
  // En CI, un échec garde sa trace (réseau, DOM, chronologie) : les échecs isolés de #232
  // n'étaient pas diagnosticables sans elle. Le job « e2e » la joint à ses artefacts.
  use: {
    baseURL: "http://localhost:1420",
    viewport: { width: 1280, height: 820 },
    trace: process.env.CI ? "retain-on-failure" : "off",
  },
  // Chromium pour tous les scénarios ; WebKit, le moteur de la vue Tauri sous macOS, pour
  // les rendus et parcours des plans 0010–0016 et 0024 (*.webkit.spec.ts, plan 0026).
  // WebKit réutilise les serveurs et le dossier de données de Chromium, sans dépendre de
  // son passage (`--project=webkit` seul réussit) ; un seul worker garde les deux en série.
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 820 } }, testIgnore: /\.webkit\.spec\.ts$/ },
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1280, height: 820 } }, testMatch: /\.webkit\.spec\.ts$/ },
  ],
  webServer: [
    {
      command: "uv run --project ../core skifer-atlas-server",
      url: `http://127.0.0.1:${API_PORT}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ATLAS_PORT: String(API_PORT),
        ATLAS_DEV_NO_TOKEN: "1",
        ATLAS_DATA_DIR: process.env.ATLAS_E2E_DATA,
        ATLAS_ACCOUNT: "anna.k", // contributrice de Groupe Nordis, référente des espaces qu'elle crée
        ATLAS_VAULT: "memory",
        ATLAS_LOG_LEVEL: "warning",
        ATLAS_COMPARE_DATA: COMPARE_DATA,
        SF_TEST_BROWSER_OPENER: "noop", // le faux Snowflake simule le navigateur du SSO
      },
    },
    ...REVIEWERS.map(({ account, port }) => ({
      command: "uv run --project ../core skifer-atlas-server",
      url: `http://127.0.0.1:${port}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ATLAS_PORT: String(port),
        ATLAS_DEV_NO_TOKEN: "1",
        ATLAS_DATA_DIR: join(process.env.ATLAS_E2E_DATA!, account),
        ATLAS_ACCOUNT: account,
        ATLAS_VAULT: "memory",
        ATLAS_LOG_LEVEL: "warning",
      },
    })),
    {
      command: "uv run --project ../core skifer-atlas-server",
      url: "http://127.0.0.1:8793/health",
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ATLAS_PORT: "8793", ATLAS_DEV_NO_TOKEN: "1",
        ATLAS_DATA_DIR: join(process.env.ATLAS_E2E_DATA!, "auth"),
        ATLAS_ACCOUNT: "julien.h", ATLAS_VAULT: "memory", ATLAS_LOG_LEVEL: "warning",
        ATLAS_GITHUB_URL: "http://127.0.0.1:8792",
        ATLAS_GITHUB_API_URL: "http://127.0.0.1:8792",
        ATLAS_GITHUB_CLIENT_ID: "Iv1.atlas-test",
        // Faux Entra (plan 0046) : la surcharge n'accepte qu'une boucle locale.
        ATLAS_ENTRA_URL: "http://127.0.0.1:8788",
        // Aucun ATLAS_COMPARE_DATA : la comparaison doit demander l'OAuth.
      },
    },
    // Rattachement d'un espace neuf à GitHub (plan 0033) : le faux GitHub répond à l'API, et
    // git redirige `https://github.com/e2e-atlas/` vers des dépôts nus du dossier de test.
    {
      command: "uv run --project ../core skifer-atlas-server",
      url: "http://127.0.0.1:8790/health",
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ATLAS_PORT: "8790", ATLAS_DEV_NO_TOKEN: "1",
        ATLAS_DATA_DIR: join(process.env.ATLAS_E2E_DATA!, "rattachement"),
        ATLAS_ACCOUNT: "anna.k", ATLAS_VAULT: "memory", ATLAS_LOG_LEVEL: "warning",
        ATLAS_GITHUB_URL: "http://127.0.0.1:8792",
        ATLAS_GITHUB_API_URL: "http://127.0.0.1:8792",
        ATLAS_GITHUB_CLIENT_ID: "Iv1.atlas-test",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `url.${GITHUB_REPOSITORIES}/.insteadOf`,
        GIT_CONFIG_VALUE_0: "https://github.com/e2e-atlas/",
      },
    },
    {
      command: "uv run --project ../core python ../core/tests/connections/fake_github.py 8792",
      url: "http://127.0.0.1:8792/health",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "uv run --project ../core skifer-atlas-server",
      url: "http://127.0.0.1:8791/health",
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ATLAS_PORT: "8791", ATLAS_DEV_NO_TOKEN: "1",
        ATLAS_DATA_DIR: join(process.env.ATLAS_E2E_DATA!, "accueil"),
        ATLAS_ACCOUNT: "anna.k", ATLAS_VAULT: "memory", ATLAS_LOG_LEVEL: "warning",
      },
    },
    // Faux Databricks (OAuth, SQL) pour Mes connexions (plan 0016). Le retour OAuth du
    // serveur écoute sur 127.0.0.1:8020 : le port doit être libre.
    {
      command: "uv run --project ../core python ../core/tests/connections/fake_databricks.py 8796",
      url: "http://127.0.0.1:8796/oidc/.well-known/oauth-authorization-server",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    // Faux compte Snowflake (SSO, paire de clés, SQL) pour Mes connexions (plan 0018) ; il
    // écrit la clé de démonstration de svc_es dans le dossier de données des tests.
    {
      command: `uv run --project ../core python ../core/tests/connections/fake_snowflake.py 8794 "${join(process.env.ATLAS_E2E_DATA, "cles-snowflake")}"`,
      url: "http://127.0.0.1:8794/health",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    // Faux BigQuery (OAuth Google, requêtes) pour Mes connexions (plan 0037, ADR 0079). Le
    // retour OAuth arrive lui aussi sur 127.0.0.1:8020 : un seul worker, jamais deux flux à la fois.
    {
      command: "uv run --project ../core python ../core/tests/connections/fake_bigquery.py 8789",
      url: "http://127.0.0.1:8789/health",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    // Faux Entra ID (OAuth Microsoft de Fabric, plan 0046, ADR 0094) pour Mes connexions, lu par
    // le serveur 8793 (ATLAS_ENTRA_URL). Retour OAuth sur 127.0.0.1:8020, comme les autres.
    {
      command: "uv run --project ../core python ../core/tests/connections/fake_entra.py 8788",
      url: "http://127.0.0.1:8788/health",
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "npx vite --port 1420 --strictPort",
      url: "http://localhost:1420",
      reuseExistingServer: false,
      env: { VITE_ATLAS_API: `http://127.0.0.1:${API_PORT}` },
    },
  ],
});
