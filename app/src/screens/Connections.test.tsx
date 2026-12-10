import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api as clientApi, type Connection, type Platform, type Workspace } from "../api";
import { expectAccessibleLandmarks } from "../test/accessibility";
import { ALTAVIA, fakeServer, workspace, type Call } from "../test/fakeServer";
import { accessLabel, Connections, suggestedId, toAccessPoint } from "./Connections";

const picker = vi.hoisted(() => ({ enabled: false }));
vi.mock("../external", () => ({ openExternal: vi.fn(async () => undefined), canPickFile: () => picker.enabled, pickFile: vi.fn() }));
import { openExternal, pickFile } from "../external";

const API = "/api/workspaces/groupe-nordis";

function connection(overrides: Partial<Connection>): Connection {
  return {
    access_point: "dbx-fr",
    platform: "databricks",
    host: "https://adb-1.azuredatabricks.net",
    schema: "gold.finance",
    entity: "nordis-fr",
    owner: "claire.m",
    owner_name: "Claire M.",
    freshness: "Quotidienne · 06:10",
    allowed: true,
    supported: true,
    auth: null,
    auth_mode: "oauth",
    login: null,
    private_key_file: null,
    my_access: "never",
    expires_in_days: null,
    ...overrides,
  };
}

const PLATFORMS: Platform[] = [
  { id: "databricks", label: "Databricks", supported: true },
  { id: "snowflake", label: "Snowflake", supported: true },
  { id: "bigquery", label: "BigQuery", supported: true },
];

const LIST: Connection[] = [
  connection({ access_point: "dbx-fr", auth: "oauth", my_access: "connected", expires_in_days: 11 }),
  connection({ access_point: "dbx-es", entity: "nordis-es", owner: "sofia.r", owner_name: "Sofia R.", auth: "oauth", my_access: "expired" }),
  connection({
    access_point: "snow-de",
    platform: "snowflake",
    host: "https://nordis-de.snowflakecomputing.com",
    schema: "FIN_GOLD.PUBLIC",
    entity: "nordis-de",
    owner: "anna.k",
    owner_name: "Anna K.",
    auth_mode: "sso",
  }),
  connection({
    access_point: "bq-it",
    platform: "bigquery",
    host: "https://bigquery.googleapis.com",
    schema: "finance.gold",
    entity: "nordis-it",
    owner: "luca.b",
    owner_name: "Luca B.",
    client_secret_known: false,
  }),
];

type Handler = (call: Call) => { status?: number; json?: unknown } | Promise<{ status?: number; json?: unknown }> | undefined;

function server(list: Connection[] | (() => Connection[]) = LIST, extra: Handler = () => undefined) {
  return fakeServer((call) => {
    const found = extra(call);
    if (found) return found;
    if (call.path === `${API}/connections` && call.method === "GET") return { json: typeof list === "function" ? list() : list };
    if (call.path === `${API}/connections/platforms`) return { json: PLATFORMS };
    if (call.path === "/api/workspaces/altavia-energie/connections") return { json: [connection({ access_point: "dbx-a1", entity: "a1" })] };
    if (call.path === "/api/workspaces/altavia-energie/connections/platforms") return { json: PLATFORMS.slice(0, 1) };
    return undefined;
  });
}

function screenFor(ws: Workspace = workspace()) {
  return <Connections ws={ws} heading={createRef()} />;
}

const row = async (name: RegExp) => (await screen.findByRole("cell", { name })).closest("tr") as HTMLElement;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(openExternal).mockClear();
  vi.mocked(pickFile).mockReset();
  picker.enabled = false;
});

describe("libellés", () => {
  it("mon accès : expiration, session, token expiré, jamais connecté", () => {
    expect(accessLabel({ my_access: "connected", auth: "oauth", expires_in_days: 11 })).toEqual({ text: "Connecté", detail: "expire dans 11 j", tone: "ok" });
    expect(accessLabel({ my_access: "connected", auth: "oauth", expires_in_days: null }).detail).toBe("session OAuth");
    expect(accessLabel({ my_access: "connected", auth: "pat", expires_in_days: null }).detail).toBe("token personnel");
    expect(accessLabel({ my_access: "expired", auth: "pat", expires_in_days: null })).toEqual({ text: "Token expiré", detail: null, tone: "warn" });
    expect(accessLabel({ my_access: "expired", auth: "oauth", expires_in_days: null }).text).toBe("Session expirée");
    expect(accessLabel({ my_access: "never", auth: null, expires_in_days: null }).text).toBe("Jamais connecté");
    expect(accessLabel({ my_access: "connected", auth: "apikey", expires_in_days: null }).detail).toBe("clé d'API");
    // Snowflake (plan 0018) : la session SSO se renouvelle, pas d'échéance affichée.
    expect(accessLabel({ my_access: "connected", auth: "sso", expires_in_days: 0 }).detail).toBe("session SSO");
    expect(accessLabel({ my_access: "connected", auth: "keypair", expires_in_days: null }).detail).toBe("paire de clés");
    expect(accessLabel({ my_access: "expired", auth: "sso", expires_in_days: null }).text).toBe("Session expirée");
    expect(accessLabel({ my_access: "expired", auth: "keypair", expires_in_days: null }).text).toBe("Clé refusée");
  });

  it("identifiant proposé et brouillon envoyé au serveur", () => {
    expect(suggestedId("databricks", "nordis-fr")).toBe("dbx-fr");
    expect(suggestedId("snowflake", "")).toBe("snow-groupe");
    const draft = { platform: "databricks", id: " dbx-de ", host: "adb-2.azuredatabricks.net", warehouse: "abc123", schema: "", entity: "nordis-de", freshness: "", role: "", auth: "sso" as const, account: "" };
    expect(toAccessPoint(draft, "anna.k")).toEqual({
      id: "dbx-de",
      platform: "databricks",
      host: "https://adb-2.azuredatabricks.net",
      warehouse_id: "abc123",
      entity: "nordis-de",
      owner: "anna.k",
    });
    expect(toAccessPoint({ ...draft, host: "http://127.0.0.1:8796", warehouse: "/sql/1.0/warehouses/abc" }, "anna.k")).toMatchObject({
      host: "http://127.0.0.1:8796",
      http_path: "/sql/1.0/warehouses/abc",
    });
    expect(toAccessPoint({ ...draft, platform: "snowflake" }, "anna.k")).not.toHaveProperty("warehouse_id");
    expect(toAccessPoint({ ...draft, platform: "snowflake", warehouse: "WH_FINANCE", role: " ANALYSTE ", auth: "keypair", account: "nordis-de" }, "anna.k")).toEqual({
      id: "dbx-de",
      platform: "snowflake",
      host: "https://adb-2.azuredatabricks.net",
      warehouse: "WH_FINANCE",
      role: "ANALYSTE",
      auth: "keypair",
      account: "nordis-de",
      entity: "nordis-de",
      owner: "anna.k",
    });
    expect(toAccessPoint({ ...draft, platform: "databricks", role: "X", account: "Y" }, "anna.k")).not.toHaveProperty("role");
  });
});

describe("mes connexions", () => {
  it("présente les clés REST sans proposer les actions des entrepôts", async () => {
    const rest = (id: string, overrides: Partial<Connection> = {}) => connection({ access_point: id, platform: "rest", schema: id, auth_mode: null, ...overrides });
    const list = [rest("sans-cle"), rest("refusee", { my_access: "expired" }), rest("au-coffre", { my_access: "connected", auth: "apikey", key_source: "vault" }), rest("mon-api", { my_access: "connected", auth: "apikey", key_source: "env" }), rest("retiree", { allowed: false }) , LIST[0]];
    const serverApi = server(list, ({ method, path }) => method === "DELETE" && path === `${API}/connections/au-coffre/token` ? { json: { revoked: true, remote_revoked: false } } : undefined);
    const revoke = vi.spyOn(clientApi, "revokeConnection");
    render(screenFor());
    for (const id of ["sans-cle", "refusee", "au-coffre", "mon-api", "retiree"]) {
      const line = within(await row(new RegExp(`^${id}$`)));
      expect(line.getByText("API REST")).toBeInTheDocument();
      expect(line.getByText("nordis-fr · clé d'API")).toBeInTheDocument();
      expect(line.queryByRole("button", { name: /Se connecter|Reconnecter|Tester/ })).not.toBeInTheDocument();
    }
    const never = within(await row(/^sans-cle$/));
    expect(never.getByText("Jamais connecté")).toBeInTheDocument();
    expect(never.getByText("atlas rest-key groupe-nordis sans-cle").tagName).toBe("CODE");
    expect(never.getByText(/Clé à enregistrer avec/)).toHaveTextContent("Clé à enregistrer avec :");
    expect(never.getByText("atlas rest-key groupe-nordis sans-cle")).toHaveClass("mono", "connections-command");
    const expired = within(await row(/^refusee$/));
    expect(expired.getByText("Clé refusée")).toBeInTheDocument();
    expect(expired.getByText(/Clé refusée : la réenregistrer avec/)).toHaveTextContent("atlas rest-key groupe-nordis refusee");
    const vault = within(await row(/^au-coffre$/));
    expect(vault.getByText("Connecté")).toBeInTheDocument();
    expect(vault.getByText("clé au coffre")).toBeInTheDocument();
    expect(vault.queryByRole("button", { name: /Révoquer/ })).not.toBeInTheDocument();
    const env = within(await row(/^mon-api$/));
    expect(env.getByText("Connecté")).toBeInTheDocument();
    expect(env.getByText("clé d'environnement")).toBeInTheDocument();
    expect(env.getByText(/Clé lue dans/)).toHaveTextContent("Clé lue dans :");
    expect(env.getByText("ATLAS_REST_KEY_MON_API")).toHaveClass("mono", "connections-command");
    expect(env.queryAllByRole("button")).toHaveLength(0);
    expect(within(await row(/^retiree$/)).getByText("Plateforme retirée par le référent")).toBeInTheDocument();
    const dbx = within(await row(/^gold.finance$/));
    expect(dbx.getByText("Databricks")).toBeInTheDocument();
    expect(dbx.getByText("nordis-fr · OAuth")).toBeInTheDocument();
    expect(dbx.getByText("expire dans 11 j")).toBeInTheDocument();
    expect(dbx.getByRole("button", { name: "Tester Databricks · dbx-fr" })).toBeInTheDocument();
    expect(dbx.getByRole("button", { name: "Révoquer Databricks · dbx-fr" })).toBeInTheDocument();
    await userEvent.click(vault.getByRole("button", { name: "Retirer la clé API REST · au-coffre" }));
    expect(revoke).toHaveBeenCalledWith("groupe-nordis", "au-coffre");
    expect(await vault.findByText("Clé retirée du coffre.")).toBeInTheDocument();
    expect(serverApi.calls.some((call) => call.path.endsWith("/authorize"))).toBe(false);
    revoke.mockRestore();
  });

  it("attend la liste avant de proposer une entité et un identifiant stables", async () => {
    let release!: (reply: { json: Connection[] }) => void;
    const pending = new Promise<{ json: Connection[] }>((resolve) => { release = resolve; });
    const api = server(LIST, ({ method, path }) => method === "GET" && path === `${API}/connections` ? pending : undefined);
    render(screenFor());
    await waitFor(() => expect(api.calls.some((c) => c.path === `${API}/connections/platforms`)).toBe(true));
    await screen.findByRole("button", { name: "Ajouter un point d'accès" });
    expect(screen.queryByRole("textbox", { name: "Identifiant" })).not.toBeInTheDocument();
    expect(screen.getByText("Chargement des points d'accès…")).toHaveAttribute("role", "status");
    expect(screen.getByText("Chargement du formulaire…")).toHaveAttribute("role", "status");
    await act(async () => release({ json: LIST }));
    const id = await screen.findByRole("textbox", { name: "Identifiant" });
    expect(id).toHaveValue("dbx-de");
    expect(screen.getByRole("combobox", { name: "Entité" })).toHaveValue("nordis-de");
    await act(async () => {});
    expect(id).toHaveValue("dbx-de");
  });

  it.each(["saisie", "valeur identique"])("conserve l'identifiant pendant la relecture après un échec : %s", async (mode) => {
    let release!: (reply: { json: Connection[] }) => void;
    const pending = new Promise<{ json: Connection[] }>((resolve) => { release = resolve; });
    let attempts = 0;
    server(LIST, ({ method, path }) => {
      if (method === "GET" && path === `${API}/connections`) {
        return ++attempts === 1 ? { status: 500, json: { detail: { message: "Liste illisible" } } } : pending;
      }
      return undefined;
    });
    render(screenFor());
    const alert = await screen.findByRole("alert");
    const id = await screen.findByRole("textbox", { name: "Identifiant" });
    expect(id).toHaveValue("dbx-fr");
    await userEvent.click(within(alert).getByRole("button", { name: "Réessayer" }));
    expect(screen.getByText("Chargement des points d'accès…")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Identifiant" })).toBe(id);
    if (mode === "saisie") {
      await userEvent.clear(id);
      await userEvent.type(id, "dbx-fr");
    } else {
      fireEvent.change(id, { target: { value: "dbx-fr" } });
    }
    await act(async () => release({ json: LIST }));
    await screen.findByRole("table", { name: "Points d'accès de l'espace" });
    expect(screen.getByRole("textbox", { name: "Identifiant" })).toBe(id);
    expect(id).toHaveValue("dbx-fr");
    expect(screen.getByRole("combobox", { name: "Entité" })).toHaveValue("nordis-fr");
  });

  it("conserve le formulaire pendant une relecture de la liste déjà chargée", async () => {
    let release!: (reply: { json: Connection[] }) => void;
    const pending = new Promise<{ json: Connection[] }>((resolve) => { release = resolve; });
    let attempts = 0;
    server(LIST, ({ method, path }) => {
      if (method === "GET" && path === `${API}/connections` && ++attempts > 1) return pending;
      if (method === "DELETE" && path === `${API}/connections/dbx-fr/token`) return { json: { revoked: true, remote_revoked: true } };
      return undefined;
    });
    render(screenFor());
    const id = await screen.findByRole("textbox", { name: "Identifiant" });
    const host = screen.getByRole("textbox", { name: "Hôte" });
    await userEvent.type(host, "exemple.net");
    await userEvent.click(screen.getByRole("button", { name: "Révoquer Databricks · dbx-fr" }));
    await waitFor(() => expect(attempts).toBe(2));
    expect(screen.getByRole("textbox", { name: "Hôte" })).toBe(host);
    await act(async () => release({ json: [...LIST, connection({ access_point: "dbx-de" })] }));
    await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-de" });
    expect(id).toHaveValue("dbx-de");
    expect(host).toHaveValue("exemple.net");
    expect(screen.getByRole("combobox", { name: "Entité" })).toHaveValue("nordis-de");
  });

  it("évite les repères dupliqués et rend les tableaux accessibles", async () => {
    server();
    render(screenFor());
    await screen.findByRole("group", { name: "Tableau : Points d'accès de l'espace" });
    await expectAccessibleLandmarks();
  });

  it("tableau : plateforme, schéma, propriétaire, fraîcheur, mon accès et actions (critères 1 et 6)", async () => {
    server();
    render(screenFor());
    const table = await screen.findByRole("table", { name: "Points d'accès de l'espace" });
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Plateforme",
      "Schéma",
      "Propriétaire",
      "Fraîcheur",
      "Mon accès",
      "Actions",
    ]);

    const fr = await row(/Claire M\./);
    expect(fr).toHaveTextContent("nordis-fr · OAuth");
    expect(fr).toHaveTextContent("gold.finance");
    expect(fr).toHaveTextContent("Quotidienne · 06:10");
    expect(within(fr).getByRole("cell", { name: /^Connecté ?· ?expire dans 11 j$/ })).toBeInTheDocument();
    expect(within(fr).getByRole("button", { name: "Tester Databricks · dbx-fr" })).toBeInTheDocument();
    expect(within(fr).getByRole("button", { name: "Révoquer Databricks · dbx-fr" })).toBeInTheDocument();

    const es = await row(/Sofia R\./);
    expect(es).toHaveTextContent("Session expirée");
    expect(within(es).getByRole("button", { name: "Reconnecter Databricks · dbx-es" })).toHaveClass("btn-primary");

    const de = await row(/Anna K\./);
    expect(de).toHaveTextContent("nordis-de · SSO");
    expect(de).toHaveTextContent("Jamais connecté");
    expect(within(de).getByRole("button", { name: "Se connecter à Snowflake · snow-de" })).toBeInTheDocument();

    const it_ = await row(/Luca B\./);
    expect(it_).toHaveTextContent("nordis-it · OAuth Google");
    expect(within(it_).getByRole("button", { name: "Se connecter à BigQuery · bq-it" })).toBeInTheDocument();
    // Aucun champ de token sans échec préalable (guide 10.6).
    expect(screen.queryByLabelText(/token/i)).not.toBeInTheDocument();
  });

  it("[S-0016-06] panneau : seules les plateformes autorisées, celles à venir désactivées (critère 6)", async () => {
    server();
    render(screenFor());
    const platform = await screen.findByRole("combobox", { name: "Plateforme (autorisées par le référent)" });
    await waitFor(() => expect(within(platform).getAllByRole("option")).toHaveLength(3));
    expect(within(platform).getByRole("option", { name: "Databricks" })).toBeEnabled();
    expect(within(platform).getByRole("option", { name: "Snowflake" })).toBeEnabled();
    expect(within(platform).getByRole("option", { name: "BigQuery" })).toBeEnabled();
    // nordis-fr est déjà déclaré en Databricks : le panneau propose l'entité suivante.
    expect(screen.getByRole("combobox", { name: "Entité" })).toHaveValue("nordis-de");
    expect(screen.getByRole("textbox", { name: "Identifiant" })).toHaveValue("dbx-de");
  });

  it("se connecter : OAuth dans le navigateur, puis Connecté sans recharger (critère 2)", async () => {
    let reads = 0;
    let connected = false;
    const list = () => [connection({ access_point: "dbx-fr", auth: connected ? "oauth" : null, my_access: connected ? "connected" : "never" })];
    const api = server(list, ({ path }) => {
      if (path === `${API}/connections/dbx-fr/authorize`) return { json: { authorize_url: "https://adb-1.azuredatabricks.net/oidc/v1/authorize?state=s" } };
      if (path === `${API}/connections/dbx-fr/status`) {
        reads += 1;
        connected = reads >= 2;
        return { json: { ...list()[0], flow: { status: connected ? "connected" : "pending", error: null }, error: null } };
      }
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" }));
    expect(openExternal).toHaveBeenCalledWith("https://adb-1.azuredatabricks.net/oidc/v1/authorize?state=s");
    expect(await screen.findByText("Terminez la connexion dans le navigateur…")).toBeInTheDocument();

    expect(await screen.findByRole("cell", { name: /^Connecté ?· ?session OAuth$/ }, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tester Databricks · dbx-fr" })).toBeInTheDocument();
    expect(api.calls.filter((c) => c.path === `${API}/connections`).length).toBeGreaterThanOrEqual(2);
  });

  it("tester puis révoquer : latence, puis Jamais connecté (critère 3)", async () => {
    let revoked = false;
    const list = () => [connection({ access_point: "dbx-fr", auth: revoked ? null : "oauth", my_access: revoked ? "never" : "connected" })];
    const api = server(list, ({ method, path }) => {
      if (path === `${API}/connections/dbx-fr/test`) return { json: { ok: true, latency_ms: 42, error: null } };
      if (path === `${API}/connections/dbx-fr/token` && method === "DELETE") {
        revoked = true;
        return { json: { revoked: true, remote_revoked: true } };
      }
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Tester Databricks · dbx-fr" }));
    expect(await screen.findByText("Connexion OK · 42 ms")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Révoquer Databricks · dbx-fr" }));
    expect(await screen.findByText("Accès révoqué, ici et chez Databricks.")).toBeInTheDocument();
    expect(await screen.findByRole("cell", { name: "Jamais connecté" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Se connecter à Databricks · dbx-fr" })).toBeInTheDocument();
    expect(api.calls.some((c) => c.method === "DELETE" && c.path === `${API}/connections/dbx-fr/token`)).toBe(true);
  });

  it("changer d'espace change la liste (critère 4)", async () => {
    server();
    const { rerender } = render(screenFor());
    expect(await screen.findByRole("cell", { name: /Claire M\./ })).toBeInTheDocument();
    rerender(screenFor(ALTAVIA));
    expect(await screen.findByText(/Espace Altavia Énergie/)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-a1" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /dbx-fr/ })).not.toBeInTheDocument();
  });

  it("[S-0008-05] échec de l'OAuth : repli par token personnel, champ masqué vidé après l'envoi", async () => {
    let saved = false;
    const list = () => [connection({ access_point: "dbx-fr", auth: saved ? "pat" : null, my_access: saved ? "connected" : "never" })];
    const api = server(list, ({ method, path }) => {
      if (path === `${API}/connections/dbx-fr/authorize`) return { json: { authorize_url: "https://adb-1.azuredatabricks.net/oidc/v1/authorize" } };
      if (path === `${API}/connections/dbx-fr/status`) {
        return { json: { ...list()[0], flow: { status: "failed", error: "access_denied" }, error: null } };
      }
      if (path === `${API}/connections/dbx-fr/token` && method === "PUT") {
        saved = true;
        return { json: list()[0] };
      }
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" }));
    expect(await screen.findByRole("alert", undefined, { timeout: 4000 })).toHaveTextContent("Connexion échouée : access_denied");

    await userEvent.click(screen.getByRole("button", { name: "Utiliser un token personnel" }));
    const field = screen.getByLabelText("Token personnel Databricks");
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveAttribute("autocomplete", "off");
    await userEvent.type(field, "dapi-secret");
    await userEvent.click(screen.getByRole("button", { name: "Ranger dans le coffre" }));

    await waitFor(() => expect(api.calls.some((c) => c.method === "PUT")).toBe(true));
    expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ token: "dapi-secret" });
    expect(await screen.findByRole("cell", { name: /^Connecté ?· ?token personnel$/ })).toBeInTheDocument();
    expect(screen.queryByLabelText("Token personnel Databricks")).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("dapi-secret");
  });

  it("nouveau point d'accès : OAuth et test sur le brouillon, puis proposition", async () => {
    let connected = false;
    const api = server(LIST, ({ method, path }) => {
      if (path === `${API}/access-point-draft/authorize`) return { json: { authorize_url: "https://adb-2.azuredatabricks.net/oidc/v1/authorize" } };
      if (path === `${API}/access-point-draft/status`) {
        connected = true;
        return { json: { ...connection({ access_point: "dbx-de" }), my_access: "connected", flow: { status: "connected", error: null }, error: null } };
      }
      if (path === `${API}/access-point-draft/test`) return { json: { ok: true, latency_ms: 7, error: null } };
      if (path === `${API}/connections` && method === "POST") return { json: { id: 9, title: "Point d'accès dbx-de" } };
      return undefined;
    });
    render(screenFor());
    await screen.findByRole("textbox", { name: "Identifiant" });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Identifiant" })).toHaveValue("dbx-de"));
    await userEvent.type(screen.getByRole("textbox", { name: "Hôte" }), "adb-2.azuredatabricks.net");
    await userEvent.type(screen.getByRole("textbox", { name: "SQL warehouse" }), "abc123");
    await userEvent.type(screen.getByRole("textbox", { name: "Schéma" }), "gold.finance");

    await userEvent.click(screen.getByRole("button", { name: "S'authentifier avec OAuth" }));
    expect(openExternal).toHaveBeenCalledWith("https://adb-2.azuredatabricks.net/oidc/v1/authorize");
    expect(await screen.findByText("Connecté : le token est rangé dans votre coffre, sous dbx-de.", undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(connected).toBe(true);

    await userEvent.click(screen.getByRole("button", { name: "Tester la connexion" }));
    expect(await screen.findByText("Connexion OK · 7 ms")).toBeInTheDocument();

    const propose = screen.getByRole("button", { name: "Proposer le point d'accès" });
    expect(propose).toBeDisabled();
    await userEvent.type(screen.getByRole("textbox", { name: "Justification" }), "Point d'accès de nordis-de.");
    await userEvent.click(propose);
    const link = await screen.findByRole("link", { name: "Voir la proposition" });
    expect(link).toHaveAttribute("href", "#/w/groupe-nordis/propositions?n=9&status=open&domain=tous");

    const expected = {
      id: "dbx-de",
      platform: "databricks",
      host: "https://adb-2.azuredatabricks.net",
      warehouse_id: "abc123",
      schema: "gold.finance",
      entity: "nordis-de",
      owner: "julien.h",
    };
    const draftCalls = api.calls.filter((c) => c.path.includes("/access-point-draft/")
      && c.method !== "GET");
    expect(draftCalls.map((c) => c.body)).toEqual(draftCalls.map(() => ({ access_point: expected })));
    expect(api.calls.find((c) => c.method === "POST" && c.path === `${API}/connections`)?.body).toEqual({
      access_point: expected,
      justification: "Point d'accès de nordis-de.",
    });
  });

  it("[S-0016-07] deux clics rapides sur « Se connecter » ne lancent qu'un flux OAuth, boutons désactivés pendant le lancement", async () => {
    let release!: () => void;
    const held = new Promise<{ json: unknown }>((resolve) => {
      release = () => resolve({ json: { authorize_url: "https://adb-1.azuredatabricks.net/oidc/v1/authorize?state=s" } });
    });
    const list = () => [connection({ access_point: "dbx-fr", auth: null, my_access: "never" })];
    const api = server(list, ({ path }) => {
      if (path === `${API}/connections/dbx-fr/authorize`) return held;
      if (path === `${API}/connections/dbx-fr/status`) return { json: { ...list()[0], flow: { status: "pending", error: null }, error: null } };
      return undefined;
    });
    render(screenFor());
    const button = await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" });
    // Deux clics dans le même tick : la garde est posée avant tout rendu.
    await act(async () => {
      button.click();
      button.click();
    });
    expect(button).toBeDisabled();
    release();
    expect(await screen.findByText("Terminez la connexion dans le navigateur…")).toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/authorize"))).toHaveLength(1);
    expect(openExternal).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("[S-0016-07] page d'autorisation abandonnée : « Annuler » arrête le flux côté serveur, puis « Se connecter » relance", async () => {
    const list = () => [connection({ access_point: "dbx-fr", auth: null, my_access: "never" })];
    const api = server(list, ({ path }) => {
      if (path === `${API}/connections/dbx-fr/authorize/cancel`) return { json: { cancelled: true } };
      if (path === `${API}/connections/dbx-fr/authorize`) return { json: { authorize_url: "https://adb-1.azuredatabricks.net/oidc/v1/authorize?state=s" } };
      if (path === `${API}/connections/dbx-fr/status`) return { json: { ...list()[0], flow: { status: "pending", error: null }, error: null } };
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" }));
    expect(await screen.findByText("Terminez la connexion dans le navigateur…")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Annuler la connexion Databricks · dbx-fr" }));
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" }));
    expect(await screen.findByText("Terminez la connexion dans le navigateur…")).toBeInTheDocument();
    const posts = api.calls.filter((c) => c.method === "POST").map((c) => c.path.replace(`${API}/connections/dbx-fr/`, ""));
    expect(posts).toEqual(["authorize", "authorize/cancel", "authorize"]);
    expect(openExternal).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("[S-0016-07] après l'annulation, la ligne montre l'état du coffre : connecté si le navigateur a abouti avant, quelle que soit la réponse", async () => {
    let connected = false;
    const list = () => [connection({ access_point: "dbx-fr", auth: connected ? "oauth" : null, my_access: connected ? "connected" : "never" })];
    server(list, ({ path }) => {
      if (path === `${API}/connections/dbx-fr/authorize/cancel`) {
        connected = true; // le navigateur a terminé pendant l'annulation
        return { json: { cancelled: true } }; // la réponse n'est pas ce que l'écran affiche
      }
      if (path === `${API}/connections/dbx-fr/authorize`) return { json: { authorize_url: "https://adb-1.azuredatabricks.net/oidc/v1/authorize?state=s" } };
      if (path === `${API}/connections/dbx-fr/status`) return { json: { ...list()[0], flow: { status: "pending", error: null }, error: null } };
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" }));
    await userEvent.click(await screen.findByRole("button", { name: "Annuler la connexion Databricks · dbx-fr" }));
    expect(await screen.findByRole("cell", { name: /^Connecté ?· ?session OAuth$/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Se connecter à Databricks · dbx-fr" })).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("[S-0016-07] brouillon : l'accès enregistré juste avant l'annulation s'affiche connecté", async () => {
    let stored = false;
    server(LIST, ({ path }) => {
      if (path === `${API}/access-point-draft/authorize`) return { json: { authorize_url: "https://adb-2.azuredatabricks.net/oidc/v1/authorize" } };
      if (path === `${API}/access-point-draft/authorize/cancel`) {
        stored = true;
        return { json: { cancelled: false } };
      }
      if (path === `${API}/access-point-draft/status`) {
        return { json: { ...connection({ access_point: "dbx-de", my_access: stored ? "connected" : "never" }), flow: { status: "pending", error: null }, error: null } };
      }
      return undefined;
    });
    render(screenFor());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Identifiant" })).toHaveValue("dbx-de"));
    await userEvent.click(screen.getByRole("button", { name: "S'authentifier avec OAuth" }));
    await userEvent.click(await screen.findByRole("button", { name: "Annuler la connexion" }));
    expect(await screen.findByText(/Connecté : le token est rangé dans votre coffre/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reconnecter avec OAuth" })).toBeInTheDocument();
  });

  it("[S-0016-07] si l'annulation échoue, l'écran le dit au lieu de laisser croire que c'est annulé", async () => {
    const list = () => [connection({ access_point: "dbx-fr", auth: null, my_access: "never" })];
    server(list, ({ path }) => {
      if (path === `${API}/connections/dbx-fr/authorize/cancel`) return { status: 503, json: { detail: { code: "vault_unavailable", message: "x" } } };
      if (path === `${API}/connections/dbx-fr/authorize`) return { json: { authorize_url: "https://adb-1.azuredatabricks.net/oidc/v1/authorize?state=s" } };
      if (path === `${API}/connections/dbx-fr/status`) return { json: { ...list()[0], flow: { status: "pending", error: null }, error: null } };
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" }));
    await userEvent.click(await screen.findByRole("button", { name: "Annuler la connexion Databricks · dbx-fr" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Trousseau du système indisponible");
  });

  it("[S-0016-07] le brouillon est verrouillé pendant la connexion : l'identifiant et l'hôte ne changent plus sous le flux", async () => {
    server(LIST, ({ path }) => {
      if (path === `${API}/access-point-draft/authorize`) return { json: { authorize_url: "https://adb-2.azuredatabricks.net/oidc/v1/authorize" } };
      if (path === `${API}/access-point-draft/status`) return { json: { ...connection({ access_point: "dbx-de" }), flow: { status: "pending", error: null }, error: null } };
      return undefined;
    });
    render(screenFor());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Identifiant" })).toHaveValue("dbx-de"));
    expect(screen.getByRole("textbox", { name: "Hôte" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "S'authentifier avec OAuth" }));
    expect(await screen.findByText(/Les champs sont verrouillés le temps de la connexion/)).toBeInTheDocument();
    for (const name of ["Identifiant", "Hôte", "Schéma"]) expect(screen.getByRole("textbox", { name })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: /Plateforme/ })).toBeDisabled();
  });

  it("[S-0016-07] le brouillon est verrouillé dès le lancement, pas seulement une fois en attente", async () => {
    let release!: () => void;
    const held = new Promise<{ json: unknown }>((resolve) => {
      release = () => resolve({ json: { authorize_url: "https://adb-2.azuredatabricks.net/oidc/v1/authorize" } });
    });
    server(LIST, ({ path }) => {
      if (path === `${API}/access-point-draft/authorize`) return held;
      if (path === `${API}/access-point-draft/status`) return { json: { ...connection({ access_point: "dbx-de" }), flow: { status: "pending", error: null }, error: null } };
      return undefined;
    });
    render(screenFor());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Identifiant" })).toHaveValue("dbx-de"));
    await userEvent.click(screen.getByRole("button", { name: "S'authentifier avec OAuth" }));
    // L'autorisation n'est pas encore répondue : le serveur autorise déjà le point d'origine.
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Identifiant" })).toBeDisabled());
    expect(screen.getByRole("textbox", { name: "Hôte" })).toBeDisabled();
    release();
    expect(await screen.findByText(/Les champs sont verrouillés le temps de la connexion/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Identifiant" })).toBeDisabled();
  });

  it("[S-0016-07] « Annuler la connexion » du panneau « Nouveau point d'accès » arrête aussi le flux du brouillon", async () => {
    const api = server(LIST, ({ path }) => {
      if (path === `${API}/access-point-draft/authorize`) return { json: { authorize_url: "https://adb-2.azuredatabricks.net/oidc/v1/authorize" } };
      if (path === `${API}/access-point-draft/authorize/cancel`) return { json: { cancelled: true } };
      if (path === `${API}/access-point-draft/status`) return { json: { ...connection({ access_point: "dbx-de" }), flow: { status: "pending", error: null }, error: null } };
      return undefined;
    });
    render(screenFor());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Identifiant" })).toHaveValue("dbx-de"));
    await userEvent.click(screen.getByRole("button", { name: "S'authentifier avec OAuth" }));
    await userEvent.click(await screen.findByRole("button", { name: "Annuler la connexion" }));
    await screen.findByRole("button", { name: "S'authentifier avec OAuth" });
    expect(screen.getByRole("textbox", { name: "Identifiant" })).toBeEnabled();
    const cancel = api.calls.find((c) => c.path === `${API}/access-point-draft/authorize/cancel`);
    expect(cancel?.method).toBe("POST");
    expect((cancel?.body as { access_point: { id: string } }).access_point.id).toBe("dbx-de");
  });

  it("[S-0016-07] le panneau « Nouveau point d'accès » ne lance pas non plus deux fois l'OAuth", async () => {
    let release!: () => void;
    const held = new Promise<{ json: unknown }>((resolve) => {
      release = () => resolve({ json: { authorize_url: "https://adb-2.azuredatabricks.net/oidc/v1/authorize" } });
    });
    const api = server(LIST, ({ path }) => {
      if (path === `${API}/access-point-draft/authorize`) return held;
      if (path === `${API}/access-point-draft/status`) return { json: { ...connection({ access_point: "dbx-de" }), flow: { status: "pending", error: null }, error: null } };
      return undefined;
    });
    render(screenFor());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Identifiant" })).toHaveValue("dbx-de"));
    const button = screen.getByRole("button", { name: "S'authentifier avec OAuth" });
    await act(async () => {
      button.click();
      button.click();
    });
    expect(button).toBeDisabled();
    release();
    expect(await screen.findByText("Terminez la connexion dans le navigateur : l'état se met à jour ici.")).toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/authorize"))).toHaveLength(1);
  });

  it("[S-0016-07] port de retour OAuth occupé : titre et consigne, pas le texte brut", async () => {
    const list = () => [connection({ access_point: "dbx-fr", auth: null, my_access: "never" })];
    server(list, ({ path }) => {
      if (path === `${API}/connections/dbx-fr/authorize`) {
        return { status: 409, json: { detail: { code: "oauth_port_busy", message: "Le port 8020 est occupé : texte brut du serveur." } } };
      }
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Une connexion OAuth est déjà en cours");
    expect(alert).toHaveTextContent("Terminez-la ou fermez-la, puis réessayez.");
    expect(alert).not.toHaveTextContent("texte brut");
    // L'échec ne bloque pas un nouvel essai.
    expect(screen.getByRole("button", { name: "Se connecter à Databricks · dbx-fr" })).toBeEnabled();
  });

  it("[S-0016-08] un test refusé pour accès expiré est expliqué, et la ligne propose « Reconnecter »", async () => {
    let expired = false;
    const list = () => [connection({ access_point: "dbx-fr", auth: "pat", my_access: expired ? "expired" : "connected" })];
    const api = server(list, ({ path }) => {
      if (path === `${API}/connections/dbx-fr/test`) {
        expired = true;
        return { json: { ok: false, latency_ms: null, error: { code: "access_expired", message: "La plateforme refuse vos identifiants : texte brut du serveur." } } };
      }
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Tester Databricks · dbx-fr" }));
    const status = await screen.findByText(/^Accès expiré\./);
    expect(status).toHaveTextContent("Reconnectez-vous depuis Mes connexions, puis réessayez.");
    expect(status).not.toHaveTextContent("texte brut");
    expect(await screen.findByRole("button", { name: "Reconnecter Databricks · dbx-fr" })).toBeInTheDocument();
    expect(await screen.findByRole("cell", { name: "Token expiré" })).toBeInTheDocument();
    expect(api.calls.filter((c) => c.path === `${API}/connections` && c.method === "GET").length).toBeGreaterThanOrEqual(2);
    expect(status).toBeInTheDocument(); // la relecture de la liste ne perd pas le message
  });

  it("[S-0016-08] tester le brouillon avant de s'être connecté : « Pas encore connecté » et la marche à suivre", async () => {
    server(LIST, ({ path }) => {
      if (path === `${API}/access-point-draft/test`) {
        return { json: { ok: false, latency_ms: null, error: { code: "not_connected", message: "Pas encore connecté à « dbx-de »." } } };
      }
      return undefined;
    });
    render(screenFor());
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Identifiant" })).toHaveValue("dbx-de"));
    await userEvent.click(screen.getByRole("button", { name: "Tester la connexion" }));
    expect(await screen.findByText(/^Pas encore connecté\. .*Connectez-vous depuis Mes connexions/)).toBeInTheDocument();
  });

  it("un code du serveur non traduit garde son message dans le résultat d'un test", async () => {
    server(LIST, ({ path }) => {
      if (path === `${API}/connections/dbx-fr/test`) {
        return { json: { ok: false, latency_ms: null, error: { code: "platform_forbidden", message: "Accès refusé par Databricks : droits insuffisants." } } };
      }
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Tester Databricks · dbx-fr" }));
    expect(await screen.findByText("Accès refusé par Databricks : droits insuffisants.")).toBeInTheDocument();
  });

  it("Snowflake en SSO : identifiant, Atlas ouvre le navigateur, puis Connecté · session SSO (plan 0018)", async () => {
    let connected = false;
    const point = { access_point: "snow-de", platform: "snowflake", auth_mode: "sso" as const, entity: "nordis-de" };
    const list = () => [connection({ ...point, auth: connected ? "sso" : null, login: connected ? "anna@nordis.example" : null, my_access: connected ? "connected" : "never" })];
    const api = server(list, ({ path }) => {
      if (path === `${API}/connections/snow-de/authorize`) return { json: { authorize_url: null } };
      if (path === `${API}/connections/snow-de/status`) {
        connected = true;
        return { json: { ...list()[0], flow: { status: "connected", error: null }, error: null } };
      }
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Snowflake · snow-de" }));
    const open = screen.getByRole("button", { name: "Ouvrir le SSO" });
    expect(open).toBeDisabled();
    expect(screen.queryByLabelText(/Passphrase/)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Identifiant Snowflake"), "anna@nordis.example");
    await userEvent.click(open);
    expect(api.calls.find((c) => c.path === `${API}/connections/snow-de/authorize`)?.body).toEqual({ user: "anna@nordis.example" });
    expect(openExternal).not.toHaveBeenCalled(); // le serveur ouvre le navigateur lui-même
    expect(await screen.findByRole("cell", { name: /^Connecté ?· ?session SSO$/ }, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tester Snowflake · snow-de" })).toBeInTheDocument();
  });

  it("Snowflake par paire de clés : chemin et passphrase, champ masqué vidé après l'envoi (plan 0018)", async () => {
    let saved = false;
    const point = { access_point: "snow-es", platform: "snowflake", auth_mode: "keypair" as const, entity: "nordis-es" };
    const list = () => [connection({ ...point, auth: saved ? "keypair" : null, my_access: saved ? "connected" : "never" })];
    const api = server(list, ({ method, path }) => {
      if (path === `${API}/connections/snow-es/key-pair` && method === "PUT") {
        const body = api.calls.at(-1)?.body as { passphrase?: string };
        if (body.passphrase !== "pass-secrete") return { status: 422, json: { detail: { code: "wrong_passphrase", message: "Passphrase incorrecte pour cette clé." } } };
        saved = true;
        return { json: list()[0] };
      }
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Snowflake · snow-es" }));
    await userEvent.type(screen.getByLabelText("Identifiant Snowflake"), "svc_es");
    await userEvent.type(screen.getByLabelText("Fichier de clé privée"), "/Users/anna/.ssh/svc_es.p8");
    const passphrase = screen.getByLabelText("Passphrase (si la clé est chiffrée)");
    expect(passphrase).toHaveAttribute("type", "password");
    expect(passphrase).toHaveAttribute("autocomplete", "off");
    expect(screen.queryByRole("button", { name: "Choisir…" })).not.toBeInTheDocument(); // hors Tauri

    await userEvent.type(passphrase, "mauvaise");
    await userEvent.click(screen.getByRole("button", { name: "Ranger dans le coffre" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Passphrase incorrecte pour cette clé.");
    expect(passphrase).toHaveValue("");

    await userEvent.type(passphrase, "pass-secrete");
    await userEvent.click(screen.getByRole("button", { name: "Ranger dans le coffre" }));
    expect(await screen.findByRole("cell", { name: /^Connecté ?· ?paire de clés$/ })).toBeInTheDocument();
    expect(await screen.findByText("Clé enregistrée : la passphrase est dans le coffre de ce poste.")).toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === "PUT").at(-1)?.body).toEqual({
      user: "svc_es",
      private_key_file: "/Users/anna/.ssh/svc_es.p8",
      passphrase: "pass-secrete",
    });
    expect(screen.queryByLabelText("Passphrase (si la clé est chiffrée)")).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("pass-secrete");
  });

  it("nouveau point d'accès Snowflake : entrepôt, rôle, paire de clés sur le brouillon (plan 0018)", async () => {
    const api = server(LIST, ({ method, path }) => {
      if (path === `${API}/access-point-draft/key-pair` && method === "PUT") return { json: connection({ access_point: "snow-es", platform: "snowflake" }) };
      if (path === `${API}/access-point-draft/test`) return { json: { ok: true, latency_ms: 12, error: null } };
      return undefined;
    });
    render(screenFor());
    const platform = await screen.findByRole("combobox", { name: "Plateforme (autorisées par le référent)" });
    await waitFor(() => expect(within(platform).getAllByRole("option")).toHaveLength(3));
    await userEvent.selectOptions(platform, "snowflake");
    expect(screen.queryByRole("textbox", { name: "SQL warehouse" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "S'authentifier avec OAuth" })).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Entité" }), "nordis-es");
    expect(screen.getByRole("textbox", { name: "Identifiant" })).toHaveValue("snow-es");
    await userEvent.type(screen.getByRole("textbox", { name: "Hôte" }), "nordis-es.snowflakecomputing.com");
    await userEvent.type(screen.getByRole("textbox", { name: "Entrepôt" }), "WH_VENTAS");
    await userEvent.type(screen.getByRole("textbox", { name: "Rôle" }), "ANALYSTE");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Authentification" }), "keypair");
    await userEvent.type(screen.getByLabelText("Identifiant Snowflake"), "svc_es");
    await userEvent.type(screen.getByLabelText("Fichier de clé privée"), "/cles/svc_es.p8");
    await userEvent.type(screen.getByLabelText("Passphrase (si la clé est chiffrée)"), "pass-secrete");
    await userEvent.click(screen.getByRole("button", { name: "Ranger dans le coffre" }));
    expect(await screen.findByText("Clé enregistrée : la passphrase est dans votre coffre, sous snow-es.")).toBeInTheDocument();
    expect(screen.getByLabelText("Passphrase (si la clé est chiffrée)")).toHaveValue("");

    await userEvent.click(screen.getByRole("button", { name: "Tester la connexion" }));
    expect(await screen.findByText("Connexion OK · 12 ms")).toBeInTheDocument();
    const expected = {
      id: "snow-es",
      platform: "snowflake",
      host: "https://nordis-es.snowflakecomputing.com",
      warehouse: "WH_VENTAS",
      role: "ANALYSTE",
      auth: "keypair",
      entity: "nordis-es",
      owner: "julien.h",
    };
    expect(api.calls.find((c) => c.path === `${API}/access-point-draft/key-pair`)?.body).toEqual({
      access_point: expected,
      user: "svc_es",
      private_key_file: "/cles/svc_es.p8",
      passphrase: "pass-secrete",
    });
    expect(api.calls.find((c) => c.path === `${API}/access-point-draft/test`)?.body).toEqual({ access_point: expected });
  });

  it.each([true, false])("indique comment autoriser une autre plateforme (référent : %s)", async (referent) => {
    server([], ({ path }) => path === `${API}/connections/platform-catalog` ? { json: [
      { ...PLATFORMS[0], allowed: true },
      { id: "fabric", label: "Microsoft Fabric", supported: true, allowed: false },
    ] } : undefined);
    render(screenFor(workspace({ space_referent: referent })));
    const panel = await screen.findByRole("complementary", { name: "Nouveau point d'accès" });
    expect(within(panel).getByRole("combobox", { name: /^Plateforme/ })).toBeInTheDocument();
    if (referent) {
      expect(await within(panel).findByRole("link", { name: "Autoriser une autre plateforme dans l'Administration" }))
        .toHaveAttribute("href", "#/w/groupe-nordis/administration");
    } else {
      expect(await within(panel).findByText("Une autre plateforme ? Un référent de l'espace l'autorise dans l'Administration.")).toBeInTheDocument();
    }
  });

  it("ne propose pas d'autorisation si toutes les plateformes prises en charge le sont déjà", async () => {
    let resolveCatalog!: (value: { json: unknown }) => void;
    server([], ({ path }) => path === `${API}/connections/platform-catalog` ? new Promise((resolve) => { resolveCatalog = resolve; }) : undefined);
    render(screenFor());
    await screen.findByRole("combobox", { name: /^Plateforme/ });
    await act(async () => resolveCatalog({ json: [
      { ...PLATFORMS[0], allowed: true },
      { id: "redshift", label: "Redshift", supported: false, allowed: false },
    ] }));
    expect(screen.queryByText(/Autoriser une autre plateforme|Une autre plateforme \?/i)).not.toBeInTheDocument();
  });

  it("explique l'état vide sans liste de plateformes périmée", async () => {
    server([], ({ path }) => path === `${API}/connections/platforms` ? { json: [] } : undefined);
    render(screenFor());
    expect(await screen.findByText("Un référent de l'espace doit autoriser une plateforme prise en charge dans l'administration avant d'ajouter un point d'accès.")).toBeInTheDocument();
  });

  it.each([true, false])("explique les plateformes absentes (référent : %s)", async (referent) => {
    server([], (call) => call.path === `${API}/connections/platforms` ? { json: [] } : undefined);
    render(screenFor(workspace({ role: referent ? "referent" : "contributeur", space_referent: referent })));
    expect(await screen.findByRole("heading", { name: "Aucune plateforme connectable autorisée" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Nouveau point d'accès" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ajouter un point d'accès" })).toBeNull();
    const link = screen.queryByRole("link", { name: "Configurer les plateformes" });
    if (referent) expect(link).toHaveAttribute("href", "#/w/groupe-nordis/administration");
    else expect(link).toBeNull();
  });

  it("un lecteur ne déclare pas de point d'accès", async () => {
    server();
    render(screenFor(workspace({ role: "lecteur", role_label: "Lecteur" })));
    await screen.findByRole("table");
    expect(screen.queryByRole("button", { name: "Ajouter un point d'accès" })).not.toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Nouveau point d'accès" })).not.toBeInTheDocument();
  });
});

describe("mes connexions : échecs et actions secondaires", () => {
  const refused = (message: string, status = 409) => ({ status, json: { detail: { code: "refus_test", message } } });

  it("une liste illisible est expliquée et « Réessayer » la relit", async () => {
    let attempts = 0;
    server(LIST, ({ method, path }) => {
      if (path === `${API}/connections` && method === "GET" && ++attempts === 1) return refused("Le dépôt de l'espace est illisible.", 500);
      return undefined;
    });
    render(screenFor());
    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("Le dépôt de l'espace est illisible.");
    await userEvent.click(within(banner).getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByRole("table", { name: "Points d'accès de l'espace" })).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("« Ajouter un point d'accès » amène le focus dans le panneau", async () => {
    server();
    render(screenFor());
    const platform = await screen.findByRole("combobox", { name: "Plateforme (autorisées par le référent)" });
    await userEvent.click(await screen.findByRole("button", { name: "Ajouter un point d'accès" }));
    expect(platform).toHaveFocus();
  });

  it("un test ou une révocation refusés s'affichent sur la ligne sans la changer", async () => {
    const api = server([LIST[0]], ({ method, path }) => {
      if (path === `${API}/connections/dbx-fr/test`) return refused("Entrepôt arrêté.");
      if (path === `${API}/connections/dbx-fr/token` && method === "DELETE") return refused("Coffre verrouillé.");
      return undefined;
    });
    render(screenFor());
    const line = await row(/Claire M\./);
    await userEvent.click(within(line).getByRole("button", { name: "Tester Databricks · dbx-fr" }));
    expect(await within(line).findByText("Entrepôt arrêté.")).toHaveClass("tone-bad");
    await userEvent.click(within(line).getByRole("button", { name: "Révoquer Databricks · dbx-fr" }));
    expect(await within(line).findByText("Coffre verrouillé.")).toHaveClass("tone-bad");
    expect(within(line).getByRole("button", { name: "Tester Databricks · dbx-fr" })).toBeEnabled();
    expect(api.calls.filter((c) => c.path === `${API}/connections` && c.method === "GET")).toHaveLength(1);
  });

  it("une révocation sans retrait chez la plateforme le dit", async () => {
    server([LIST[0]], ({ method, path }) =>
      path === `${API}/connections/dbx-fr/token` && method === "DELETE" ? { json: { revoked: true, remote_revoked: false } } : undefined);
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Révoquer Databricks · dbx-fr" }));
    expect(await screen.findByText("Accès retiré du coffre.")).toHaveClass("tone-ok");
  });

  it("une plateforme retirée par le référent garde les actions de gestion", async () => {
    server([connection({ access_point: "dbx-fr", allowed: false })]);
    render(screenFor());
    const line = await row(/Claire M\./);
    expect(line).toHaveTextContent("Plateforme retirée par le référent");
    expect(within(line).queryByRole("button", { name: /Se connecter|Tester|Révoquer/ })).toBeNull();
    expect(within(line).getByRole("button", { name: "Retirer le point d'accès dbx-fr" })).toBeEnabled();
  });

  it("token personnel : Annuler referme le champ ; un refus du coffre est expliqué et le champ vidé", async () => {
    const api = server([LIST[2], connection({ access_point: "dbx-fr" })], ({ method, path }) => {
      if (path === `${API}/connections/dbx-fr/authorize`) return refused("Client OAuth inconnu.", 400);
      if (path === `${API}/connections/dbx-fr/token` && method === "PUT") return refused("Coffre verrouillé.", 500);
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Client OAuth inconnu.");
    await userEvent.click(screen.getByRole("button", { name: "Utiliser un token personnel" }));
    await userEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByLabelText("Token personnel Databricks")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Utiliser un token personnel" }));
    const field = screen.getByLabelText("Token personnel Databricks");
    expect(screen.getByRole("button", { name: "Ranger dans le coffre" })).toBeDisabled();
    await userEvent.type(field, "dapi-secret");
    await userEvent.click(screen.getByRole("button", { name: "Ranger dans le coffre" }));
    expect(await screen.findByText("Coffre verrouillé.")).toHaveClass("field-error");
    expect(field).toHaveValue("");
    expect(api.calls.find((c) => c.method === "PUT")?.body).toEqual({ token: "dapi-secret" });
  });

  it("nouveau point d'accès : un identifiant saisi à la main n'est plus recalculé avec l'entité", async () => {
    server();
    render(screenFor());
    const id = await screen.findByRole("textbox", { name: "Identifiant" });
    await waitFor(() => expect(id).toHaveValue("dbx-de"));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Entité" }), "nordis-es");
    expect(id).toHaveValue("dbx-es");
    await userEvent.clear(id);
    await userEvent.type(id, "dbx-perso");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Entité" }), "");
    expect(id).toHaveValue("dbx-perso");
  });

  it("nouveau point d'accès : test et déclaration refusés sont expliqués", async () => {
    const api = server(LIST, ({ method, path }) => {
      if (path === `${API}/access-point-draft/test`) return refused("Hôte injoignable.", 502);
      if (path === `${API}/connections` && method === "POST") return refused("Un point d'accès porte déjà cet identifiant.");
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Tester la connexion" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Hôte injoignable.");
    await userEvent.type(screen.getByRole("textbox", { name: "Justification" }), "Point de nordis-de.");
    await userEvent.click(screen.getByRole("button", { name: "Proposer le point d'accès" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Un point d'accès porte déjà cet identifiant.");
    expect(screen.queryByRole("link", { name: "Voir la proposition" })).toBeNull();
    // La justification reste, pour réessayer sans la retaper.
    expect(screen.getByRole("textbox", { name: "Justification" })).toHaveValue("Point de nordis-de.");
    expect(api.calls.filter((c) => c.method === "POST" && c.path === `${API}/connections`)).toHaveLength(1);
  });

  it("les identifiants de brouillon restés au coffre s'oublient un par un", async () => {
    let stored = [{ id: "dbx-essai", host: "https://adb-9.azuredatabricks.net" }, { id: "snow-essai", host: "https://x.snowflakecomputing.com" }];
    const api = server(LIST, ({ method, path }) => {
      if (path === `${API}/access-point-draft/credentials` && method === "GET") return { json: stored };
      if (path === `${API}/access-point-draft/credentials/dbx-essai` && method === "DELETE") {
        stored = stored.filter((s) => s.id !== "dbx-essai");
        return { json: { removed: true } };
      }
      if (path === `${API}/access-point-draft/credentials/snow-essai` && method === "DELETE") return refused("Trousseau verrouillé.", 500);
      return undefined;
    });
    render(screenFor());
    const section = await screen.findByRole("region", { name: "Identifiants de brouillon non déclarés" });
    expect(within(section).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "dbx-essai · https://adb-9.azuredatabricks.net Oublier",
      "snow-essai · https://x.snowflakecomputing.com Oublier",
    ]);
    await userEvent.click(within(within(section).getAllByRole("listitem")[0]).getByRole("button", { name: "Oublier" }));
    await waitFor(() => expect(within(section).getAllByRole("listitem")).toHaveLength(1));
    expect(api.calls.some((c) => c.method === "DELETE" && c.path === `${API}/access-point-draft/credentials/dbx-essai`)).toBe(true);
    await userEvent.click(within(section).getByRole("button", { name: "Oublier" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Trousseau verrouillé.");
    expect(within(section).getByText("snow-essai")).toBeInTheDocument();
  });

  it("au-delà de 5 minutes sans réponse de la plateforme, l'attente s'arrête et le dit", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      server([connection({ access_point: "dbx-fr" })], ({ path }) => {
        if (path === `${API}/connections/dbx-fr/authorize`) return { json: { authorize_url: "https://adb-1/authorize" } };
        if (path === `${API}/connections/dbx-fr/status`) return { json: { ...connection({ access_point: "dbx-fr" }), flow: { status: "pending", error: null }, error: null } };
        return undefined;
      });
      render(screenFor());
      await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" }));
      expect(await screen.findByText("Terminez la connexion dans le navigateur…")).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 2000));
      expect(await screen.findByRole("alert")).toHaveTextContent("Délai dépassé : La connexion n'a pas abouti en 5 minutes : réessayer.");
      expect(screen.getByRole("button", { name: "Se connecter à Databricks · dbx-fr" })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("un échec signalé sans détail par la plateforme reçoit un texte par défaut", async () => {
    server([connection({ access_point: "dbx-fr" })], ({ path }) => {
      if (path === `${API}/connections/dbx-fr/authorize`) return { json: { authorize_url: "https://adb-1/authorize" } };
      if (path === `${API}/connections/dbx-fr/status`) return { json: { ...connection({ access_point: "dbx-fr" }), flow: { status: "expired", error: null }, error: null } };
      return undefined;
    });
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Databricks · dbx-fr" }));
    expect(await screen.findByRole("alert", undefined, { timeout: 4000 })).toHaveTextContent("Connexion échouée : La plateforme a refusé la connexion.");
  });
});

describe("sélecteur de fichier natif (plan 0018)", () => {
  const point = { access_point: "snow-es", platform: "snowflake", auth_mode: "keypair" as const, entity: "nordis-es" };

  it("sous Tauri, « Choisir… » remplit le chemin de la clé ; une annulation le laisse intact", async () => {
    picker.enabled = true;
    vi.mocked(pickFile).mockResolvedValueOnce("/Users/anna/.ssh/svc_es.p8").mockResolvedValueOnce(null);
    server([connection(point)]);
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Snowflake · snow-es" }));
    const key = screen.getByLabelText("Fichier de clé privée");
    await userEvent.click(screen.getByRole("button", { name: "Choisir…" }));
    expect(pickFile).toHaveBeenCalledWith("Fichier de clé privée Snowflake");
    await waitFor(() => expect(key).toHaveValue("/Users/anna/.ssh/svc_es.p8"));
    await userEvent.click(screen.getByRole("button", { name: "Choisir…" }));
    await waitFor(() => expect(pickFile).toHaveBeenCalledTimes(2));
    expect(key).toHaveValue("/Users/anna/.ssh/svc_es.p8");
  });

  it("un sélecteur en échec est expliqué", async () => {
    picker.enabled = true;
    vi.mocked(pickFile).mockRejectedValueOnce(new Error("dialogue indisponible"));
    server([connection(point)]);
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à Snowflake · snow-es" }));
    await userEvent.click(screen.getByRole("button", { name: "Choisir…" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("dialogue indisponible");
  });
});

describe("BigQuery (plan 0037)", () => {
  const bq = (known = false) => connection({ access_point: "bq-it", platform: "bigquery", client_secret_known: known });
  it("[S-0037-01] demande le secret masqué puis le vide dès l'envoi", async () => {
    let release!: (value: { json: unknown }) => void;
    const pending = new Promise<{ json: unknown }>((resolve) => { release = resolve; });
    const api = server([bq()], ({ path, body }) => path.endsWith("/bq-it/authorize") ? (Object.keys(body as object).length === 0 ? { status: 422, json: { detail: { code: "client_secret_required", message: "Secret requis." } } } : pending) : undefined);
    render(screenFor());
    expect(await screen.findAllByRole("button", { name: "Se connecter à BigQuery · bq-it" })).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Se connecter à BigQuery · bq-it" }));
    const input = await screen.findByLabelText("Secret du client OAuth");
    expect(api.calls.filter((c) => c.path.endsWith("/bq-it/authorize")).map((c) => c.body)).toEqual([{}]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(input).not.toHaveAccessibleDescription(/Secret requis/);
    expect(input).toHaveAttribute("type", "password");
    await userEvent.type(input, "secret-test");
    await userEvent.click(within(input.closest("tr")!).getByRole("button", { name: "Se connecter" }));
    expect(input).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("secret-test");
    expect(api.calls.filter((c) => c.path.endsWith("/bq-it/authorize")).map((c) => c.body)).toEqual([{}, { client_secret: "secret-test" }]);
    await act(async () => release({ json: { authorize_url: "https://accounts.google.com/autoriser" } }));
    expect(openExternal).toHaveBeenCalledWith("https://accounts.google.com/autoriser");
  });
  it("[S-0037-01] affiche le refus après l'envoi d'un secret", async () => {
    server([bq()], ({ path, body }) => path.endsWith("/bq-it/authorize") ? { status: 422, json: { detail: { code: "client_secret_required", message: Object.keys(body as object).length ? "Secret refusé." : "Secret requis." } } } : undefined);
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à BigQuery · bq-it" }));
    const input = await screen.findByLabelText("Secret du client OAuth");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await userEvent.type(input, "secret-test");
    await userEvent.click(within(input.closest("tr")!).getByRole("button", { name: "Se connecter" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Secret refusé.");
  });
  it("[S-0037-02] utilise un secret connu sans le demander", async () => {
    const api = server([bq(true)], ({ path }) => path.endsWith("/bq-it/authorize") ? { json: { authorize_url: "https://accounts.google.com/autoriser" } } : undefined);
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à BigQuery · bq-it" }));
    expect(screen.queryByLabelText("Secret du client OAuth")).not.toBeInTheDocument();
    expect(api.calls.find((c) => c.path.endsWith("/bq-it/authorize"))?.body).toEqual({});
  });
  it("[S-0037-03] redemande le secret si le client a changé", async () => {
    server([bq(true)], ({ path }) => path.endsWith("/bq-it/authorize") ? { status: 422, json: { detail: { code: "client_secret_required", message: "Nouveau secret requis." } } } : undefined);
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à BigQuery · bq-it" }));
    expect(await screen.findByLabelText("Secret du client OAuth")).toHaveAccessibleDescription(/Nouveau secret requis/);
    expect(screen.queryByText("Utiliser un token personnel")).not.toBeInTheDocument();
  });
  it.each([["oauth_client_required", "« oauth_client_id » est requis."], ["invalid_access_point", "« project » est requis."]])("[S-0037-04] déclaration à corriger : %s", async (code, reason) => {
    const api = server([bq()], ({ path }) => path.endsWith("/bq-it/authorize") ? { status: 422, json: { detail: { code, message: reason } } } : undefined);
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à BigQuery · bq-it" }));
    expect(screen.queryByLabelText("Secret du client OAuth")).not.toBeInTheDocument();
    expect(await screen.findByText("Ce point d’accès doit être complété par une proposition.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(reason);
    expect(api.calls.filter((c) => c.path.endsWith("/bq-it/authorize")).map((c) => c.body)).toEqual([{}]);
    expect(screen.queryByRole("button", { name: "Se connecter à BigQuery · bq-it" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Secret du client OAuth")).not.toBeInTheDocument();
    expect(screen.queryByText("Utiliser un token personnel")).not.toBeInTheDocument();
  });
  it("montre la raison du serveur pour un point BigQuery déclaré sans projet", async () => {
    server([bq(true)], ({ path }) => path.endsWith("/bq-it/authorize") ? { status: 422, json: { detail: { code: "invalid_access_point", message: "« project » est requis pour BigQuery." } } } : undefined);
    render(screenFor());
    await userEvent.click(await screen.findByRole("button", { name: "Se connecter à BigQuery · bq-it" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Point d'accès invalide : « project » est requis pour BigQuery.");
    expect(screen.getByText(/complété par une proposition/)).toBeInTheDocument();
  });
  it.each(["databricks", "bigquery"])("brouillon %s invalide : raison du serveur sans consigne de proposition", async (platform) => {
    const reason = platform === "databricks" ? "« warehouse » est requis." : "« host » BigQuery doit désigner l'API officielle.";
    server([], ({ path }) => path.endsWith("/access-point-draft/test") ? { status: 422, json: { detail: { code: "invalid_access_point", message: reason } } } : undefined);
    render(screenFor());
    if (platform === "bigquery") {
      await userEvent.selectOptions(await screen.findByLabelText("Plateforme (autorisées par le référent)"), platform);
      await userEvent.type(screen.getByLabelText(/Projet/), "projet-test");
      await userEvent.type(screen.getByLabelText(/Client OAuth/), "client-google");
    }
    await userEvent.click(await screen.findByRole("button", { name: "Tester la connexion" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(platform === "databricks" ? "L'opération a échoué" : "Point d'accès invalide");
    expect(alert).toHaveTextContent(reason);
    expect(screen.queryByText(/doit être complété par une proposition/)).not.toBeInTheDocument();
  });
  it("[S-0037-05] brouillon : champs, validation et corps d'autorisation", async () => {
    const api = server([], ({ path, method }) => {
      if (path.endsWith("/access-point-draft/authorize")) return { json: { authorize_url: "https://accounts.google.com/autoriser" } };
      if (path.endsWith("/access-point-draft/test")) return { json: { ok: true, latency_ms: 12, error: null } };
      if (path === `${API}/connections` && method === "POST") return { json: { id: 42, title: "BigQuery" } };
      return undefined;
    });
    render(screenFor());
    await userEvent.selectOptions(await screen.findByLabelText("Plateforme (autorisées par le référent)"), "bigquery");
    expect(screen.getByLabelText("Identifiant")).toHaveValue("bq-fr");
    expect(screen.queryByLabelText("Hôte")).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Projet/), "INVALIDE");
    expect(screen.getByText(/De 6 à 30 caractères/)).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText(/Projet/));
    await userEvent.type(screen.getByLabelText(/Projet/), "projet-test");
    await userEvent.type(screen.getByLabelText("Emplacement"), "EU");
    await userEvent.type(screen.getByLabelText("Jeu de données"), "finance");
    await userEvent.type(screen.getByLabelText(/Client OAuth/), "client-google");
    const secret = screen.getByLabelText("Secret du client OAuth");
    await userEvent.type(secret, "secret-test");
    expect(screen.getAllByRole("button", { name: "Se connecter" })).toHaveLength(1);
    await userEvent.type(secret, "{Enter}");
    expect(secret).toHaveValue("");
    expect(document.body).not.toHaveTextContent("secret-test");
    const point = { id: "bq-fr", platform: "bigquery", host: "https://bigquery.googleapis.com", owner: "julien.h", project: "projet-test", location: "EU", oauth_client_id: "client-google", schema: "finance", entity: "nordis-fr" };
    expect(api.calls.find((c) => c.path.endsWith("/access-point-draft/authorize"))?.body).toEqual({ access_point: point, client_secret: "secret-test" });
    await userEvent.click(screen.getByRole("button", { name: "Tester la connexion" }));
    expect(await screen.findByText("Connexion OK · 12 ms")).toBeInTheDocument();
    expect(api.calls.find((c) => c.path.endsWith("/access-point-draft/test"))?.body).toEqual({ access_point: point });
    await userEvent.type(screen.getByLabelText("Justification"), "Pour les analyses");
    await userEvent.click(screen.getByRole("button", { name: "Proposer le point d'accès" }));
    await screen.findByText(/Proposition n° 42 ouverte/);
    expect(api.calls.find((c) => c.path === `${API}/connections` && c.method === "POST")?.body).toEqual({ access_point: point, justification: "Pour les analyses" });
  });
});

it("modifie ou retire un point déclaré avec justification", async () => {
  const user = userEvent.setup();
  const declaration = { id: "dbx-fr", platform: "databricks", host: "https://adb-1.azuredatabricks.net", warehouse_id: "abc123", schema: "gold.finance", entity: "nordis-fr", owner: "claire.m", freshness: "Quotidienne · 06:10" };
  const calls = server([connection({ declaration })], ({ method, path }) => method === "POST" && path.endsWith("/removal") ? { json: { id: 8, title: "Retrait" } } : method === "POST" && path === `${API}/connections` ? { json: { id: 7, title: "Modification" } } : undefined);
  render(screenFor());
  await user.click(await screen.findByRole("button", { name: "Modifier le point d'accès dbx-fr" }));
  expect(screen.getByRole("heading", { name: "Modifier le point d'accès dbx-fr" })).toBeInTheDocument();
  expect(screen.getByLabelText("Identifiant")).toHaveValue("dbx-fr");
  expect(screen.getByLabelText("Identifiant")).toHaveAttribute("readonly");
  expect(screen.getByLabelText(/Plateforme \(autorisées/)).toBeDisabled();
  await user.type(screen.getByLabelText("Justification"), "Corriger");
  expect(screen.getByRole("button", { name: "Proposer la modification" })).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("Entité"), "");
  expect(screen.getByRole("button", { name: "Proposer la modification" })).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Proposer la modification" }));
  expect(await screen.findByText(/Proposition n° 7 ouverte/)).toBeInTheDocument();
  const modification = calls.calls.find((call) => call.method === "POST" && call.path === `${API}/connections`);
  expect(modification).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Retirer le point d'accès dbx-fr" }));
  expect(screen.getByRole("complementary", { name: "Retirer le point d'accès dbx-fr ?" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Retirer le point d'accès dbx-fr ?" })).toBeInTheDocument();
  const submit = screen.getByRole("button", { name: "Proposer le retrait" });
  expect(submit).toBeDisabled();
  await user.type(screen.getByLabelText("Justification"), "Doublon");
  await user.click(submit);
  expect(await screen.findByText(/Proposition n° 8 ouverte/)).toBeInTheDocument();
});

it("affiche le nom de l’entité du point d’accès", async () => {
  server(); render(screenFor(workspace({ entity_labels: { "nordis-de": "Nordis Allemagne" } })));
  expect(await screen.findByText(/Nordis Allemagne ·/)).toBeInTheDocument();
});


it("Fabric : champs et GUID, ligne et modification", async () => {
  const declaration = { id: "fab-fr", platform: "fabric", host: "https://sql.datawarehouse.fabric.microsoft.com", database: "lake", schema: "finance", tenant_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", oauth_client_id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", owner: "claire.m", entity: "nordis-fr" };
  server([connection({ access_point: "fab-fr", platform: "fabric", declaration })], ({ path }) => path.endsWith("/connections/platforms") ? { json: [...PLATFORMS, { id: "fabric", label: "Microsoft Fabric", supported: true }] } : undefined);
  render(screenFor());
  expect(await screen.findByText(/OAuth Entra/)).toBeInTheDocument();
  await userEvent.selectOptions(await screen.findByLabelText("Plateforme (autorisées par le référent)"), "fabric");
  expect(screen.getByText(/Point de terminaison SQL du Warehouse/)).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText(/ID de l'annuaire/), "invalide");
  expect(screen.getByText("Format GUID attendu.")).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Se connecter avec Microsoft" }).at(-1)).toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Modifier le point d'accès fab-fr" }));
  expect(screen.getByLabelText(/ID de l'annuaire/)).toHaveValue(declaration.tenant_id);
  expect(screen.getByLabelText(/ID d'application/)).toHaveValue(declaration.oauth_client_id);
  expect(screen.getByLabelText(/^Base/)).toHaveValue("lake");
  expect(screen.getByRole("button", { name: "Retirer le point d'accès fab-fr" })).toBeInTheDocument();
});

const FABRIC_PLATFORM = { id: "fabric", label: "Microsoft Fabric", supported: true };

it("Fabric : exemples du panneau 10.6", async () => {
  server([], ({ path }) => path.endsWith("/connections/platforms") ? { json: [...PLATFORMS, FABRIC_PLATFORM] } : undefined);
  render(screenFor());
  await userEvent.selectOptions(await screen.findByLabelText("Plateforme (autorisées par le référent)"), "fabric");
  expect(screen.getByLabelText(/Serveur SQL/)).toHaveAttribute("placeholder", "…datawarehouse.fabric.microsoft.com");
  expect(screen.getByLabelText(/^Base/)).toHaveAttribute("placeholder", "Warehouse ou Lakehouse");
  expect(screen.getByLabelText(/^Schéma/)).toHaveAttribute("placeholder", "finance");
  expect(screen.getByLabelText(/ID de l'annuaire/)).toHaveAttribute("placeholder", "GUID");
  expect(screen.getByLabelText(/ID d'application/)).toHaveAttribute("placeholder", "GUID");
});

it("brouillon refusé : affiche les diagnostics et une consigne", async () => {
  server([], ({ path }) => path.endsWith("/access-point-draft/test") ? { status: 422, json: { detail: { code: "invalid_access_point", message: "Le point d'accès est refusé.", issues: [{ message: "« host » doit désigner un serveur valide." }, { message: "« schema » est requis." }] } } } : undefined);
  render(screenFor());
  await userEvent.click(await screen.findByRole("button", { name: "Tester la connexion" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("« host » doit désigner un serveur valide.");
  expect(alert).toHaveTextContent("« schema » est requis.");
  expect(alert).toHaveTextContent(/Corrigez/);
});

it("Fabric : le serveur est validé à la saisie", async () => {
  server([], ({ path }) => path.endsWith("/connections/platforms") ? { json: [...PLATFORMS, FABRIC_PLATFORM] } : undefined);
  render(screenFor());
  await userEvent.selectOptions(await screen.findByLabelText("Plateforme (autorisées par le référent)"), "fabric");
  await userEvent.type(screen.getByLabelText(/Serveur SQL/), "exemple.com");
  expect(screen.getByText(/serveur SQL Fabric ou une boucle locale/)).toBeInTheDocument();
});

it("Fabric : les noms accessibles distinguent les points à connecter", async () => {
  server([connection({ access_point: "fab-fr", platform: "fabric" }), connection({ access_point: "fab-de", platform: "fabric" })]);
  render(screenFor());
  expect(await screen.findByRole("button", { name: "Se connecter avec Microsoft · fab-fr" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Se connecter avec Microsoft · fab-de" })).toBeInTheDocument();
});

it("Fabric : une session expirée propose Reconnecter", async () => {
  server([connection({ access_point: "fab-fr", platform: "fabric", my_access: "expired", auth: "oauth" })]);
  render(screenFor());
  const button = await screen.findByRole("button", { name: "Reconnecter Microsoft Fabric · fab-fr" });
  expect(button).toHaveTextContent("Reconnecter");
  expect(button).toHaveClass("btn-primary");
});

it("Fabric : accepte le serveur SQL et la boucle locale, refuse les adresses incorrectes", async () => {
  server([], ({ path }) => path.endsWith("/connections/platforms") ? { json: [...PLATFORMS, FABRIC_PLATFORM] } : undefined);
  render(screenFor());
  await userEvent.selectOptions(await screen.findByLabelText("Plateforme (autorisées par le référent)"), "fabric");
  fireEvent.change(screen.getByLabelText(/^Base/), { target: { value: "lake" } });
  fireEvent.change(screen.getByLabelText(/^Schéma/), { target: { value: "finance" } });
  fireEvent.change(screen.getByLabelText(/ID de l'annuaire/), { target: { value: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa" } });
  fireEvent.change(screen.getByLabelText(/ID d'application/), { target: { value: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" } });
  const host = screen.getByLabelText(/Serveur SQL/);
  const button = screen.getByRole("button", { name: "Se connecter avec Microsoft" });
  for (const value of ["sql.datawarehouse.fabric.microsoft.com", "https://sql.datawarehouse.fabric.microsoft.com/", "http://localhost:8000", "http://127.0.0.1:8000", "http://[::1]:8000"]) {
    fireEvent.change(host, { target: { value } });
    expect(button, value).toBeEnabled();
  }
  for (const value of ["example.com", "http://sql.datawarehouse.fabric.microsoft.com", "https://sql.datawarehouse.fabric.microsoft.com:443", "https://sql.datawarehouse.fabric.microsoft.com/path", "https://user@sql.datawarehouse.fabric.microsoft.com", "http://localhost:99999"]) {
    fireEvent.change(host, { target: { value } });
    expect(button, value).toBeDisabled();
  }
});
