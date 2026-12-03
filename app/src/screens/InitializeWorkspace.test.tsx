import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { fakeServer, type Call } from "../test/fakeServer";
import { openExternal } from "../external";
import { JoinWorkspace } from "./JoinWorkspace";

vi.mock("../external", () => ({ openExternal: vi.fn(async () => undefined) }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });
const remote = "https://github.com/acme/repo";
async function start(reason: string) {
  fakeServer((call: Call) => {
    if (call.path.endsWith("/join")) return { status: 422, json: { detail: { code: "invalid_workspace", message: "absent", issues: [{ reason }] } } };
    if (call.path.endsWith("/initialize")) return { json: { created: true, branch: "atlas/init", pull_request: { number: 1, url: "https://github.com/acme/repo/pull/1" } } };
    return undefined;
  });
  render(<JoinWorkspace onClose={() => undefined} onJoined={() => undefined} />);
  await userEvent.type(screen.getByLabelText(/Adresse du dépôt/), remote);
  await userEvent.click(screen.getByRole("button", { name: "Cloner et ouvrir" }));
  await screen.findByText("Ce dépôt n'est pas un espace Atlas");
}
it("[S-0038-05] propose l'initialisation uniquement si atlas.yaml manque", async () => {
  await start("missing_atlas_yaml");
  expect(screen.getByRole("button", { name: "Initialiser ce dépôt comme espace" })).toBeInTheDocument();
});
it("un espace invalide pour une autre raison ne propose pas l'initialisation", async () => {
  await start("invalid_atlas_yaml");
  expect(screen.queryByRole("button", { name: "Initialiser ce dépôt comme espace" })).toBeNull();
});
it("[S-0038-05] valide les champs et ouvre la pull request", async () => {
  await start("missing_atlas_yaml");
  await userEvent.click(screen.getByRole("button", { name: "Initialiser ce dépôt comme espace" }));
  await userEvent.click(screen.getByRole("button", { name: "Proposer l'initialisation" }));
  expect(screen.getByText("Le nom est requis.")).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText(/^Nom/), "Maison");
  expect(screen.getByLabelText(/^Identifiant/)).toHaveValue("maison");
  await userEvent.click(screen.getByRole("button", { name: "Proposer l'initialisation" }));
  expect(await screen.findByText("Pull request créée")).toBeInTheDocument();
  expect(screen.getByText(/Fusionnez-la sur GitHub/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole("link", { name: "Ouvrir la pull request" }));
  await waitFor(() => expect(openExternal).toHaveBeenCalledWith("https://github.com/acme/repo/pull/1"));
});

it.each([
  ["workspace_already_initialized", "Espace déjà initialisé"],
  ["initialization_branch_exists", "Branche d’initialisation existante"],
  ["remote_empty", "Dépôt vide"],
  ["remote_not_writable", "Pas de droit d'écriture sur ce dépôt"],
  ["unsupported_host", "Hébergeur non pris en charge"],
  ["host_auth_failed", "GitHub demande une connexion"],
])("[S-0038-06] traduit le refus %s", async (code, title) => {
  fakeServer((call: Call) => {
    if (call.path.endsWith("/join")) return { status: 422, json: { detail: { code: "invalid_workspace", issues: [{ reason: "missing_atlas_yaml" }] } } };
    if (call.path.endsWith("/initialize")) return { status: 422, json: { detail: { code, message: "erreur" } } };
    return undefined;
  });
  render(<JoinWorkspace onClose={() => undefined} onJoined={() => undefined} />);
  await userEvent.type(screen.getByLabelText(/Adresse du dépôt/), remote);
  await userEvent.click(screen.getByRole("button", { name: "Cloner et ouvrir" }));
  await userEvent.click(await screen.findByRole("button", { name: "Initialiser ce dépôt comme espace" }));
  await userEvent.type(screen.getByLabelText(/^Nom/), "Maison");
  await userEvent.click(screen.getByRole("button", { name: "Proposer l'initialisation" }));
  expect(await screen.findByText(title)).toBeInTheDocument();
  if (code === "host_auth_failed") expect(screen.getByRole("button", { name: "Se connecter à GitHub" })).toBeInTheDocument();
});

it.each(["adhésion", "initialisation"])("indique où se connecter pour une erreur GitHub pendant l'%s", async (parcours) => {
  fakeServer((call: Call) => {
    if (call.path.endsWith("/join")) return parcours === "adhésion"
      ? { status: 502, json: { detail: { code: "host_auth_failed" } } }
      : { status: 422, json: { detail: { code: "invalid_workspace", issues: [{ reason: "missing_atlas_yaml" }] } } };
    if (call.path.endsWith("/initialize")) return { status: 502, json: { detail: { code: "host_auth_failed" } } };
    return undefined;
  });
  render(<JoinWorkspace onClose={() => undefined} onJoined={() => undefined} />);
  await userEvent.type(screen.getByLabelText(/Adresse du dépôt/), remote);
  await userEvent.click(screen.getByRole("button", { name: "Cloner et ouvrir" }));
  if (parcours === "initialisation") {
    await userEvent.click(await screen.findByRole("button", { name: "Initialiser ce dépôt comme espace" }));
    await userEvent.type(screen.getByLabelText(/^Nom/), "Maison");
    await userEvent.click(screen.getByRole("button", { name: "Proposer l'initialisation" }));
  }
  const alert = await screen.findByRole("alert");
  expect(alert.querySelector("strong")).toHaveTextContent(/^GitHub demande une connexion$/);
  expect(alert.querySelector("span")).toHaveTextContent(/^Connectez-vous à GitHub ci-dessous : l'opération reprendra ensuite\.$/);
  expect(screen.getByRole("button", { name: "Se connecter à GitHub" })).toBeInTheDocument();
});

it("attend la réponse sans double envoi et reprend une pull request existante", async () => {
  let finish!: (value: { json: unknown }) => void;
  const response = new Promise<{ json: unknown }>((resolve) => { finish = resolve; });
  const fake = fakeServer((call: Call) => {
    if (call.path.endsWith("/join")) return { status: 422, json: { detail: { code: "invalid_workspace", issues: [{ reason: "missing_atlas_yaml" }] } } };
    if (call.path.endsWith("/initialize")) return response;
    return undefined;
  });
  render(<JoinWorkspace onClose={() => undefined} onJoined={() => undefined} />);
  await userEvent.type(screen.getByLabelText(/Adresse du dépôt/), remote);
  await userEvent.click(screen.getByRole("button", { name: "Cloner et ouvrir" }));
  await userEvent.click(await screen.findByRole("button", { name: "Initialiser ce dépôt comme espace" }));
  await userEvent.type(screen.getByLabelText(/^Nom/), "Maison");
  const submit = screen.getByRole("button", { name: "Proposer l'initialisation" });
  await userEvent.dblClick(submit);
  expect(submit).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("Initialisation du dépôt");
  expect(fake.calls.filter((call) => call.path.endsWith("/initialize"))).toHaveLength(1);
  finish({ json: { created: false, branch: "atlas/init", pull_request: { number: 1, url: "https://github.com/acme/repo/pull/1" } } });
  expect(await screen.findByText("Pull request existante")).toBeInTheDocument();
});

it("[S-0038-07] transmet le flux GitHub obtenu pendant le clonage à l'initialisation", async () => {
  const fake = fakeServer((call: Call) => {
    if (call.path === "/api/workspaces/join") return (call.body as { github_flow?: string }).github_flow
      ? { status: 422, json: { detail: { code: "invalid_workspace", issues: [{ reason: "missing_atlas_yaml" }] } } }
      : { status: 502, json: { detail: { code: "clone_failed" } } };
    if (call.path === "/api/github/device") return { json: { flow: "f1", user_code: "CODE", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 0 } };
    if (call.path === "/api/github/device/f1") return { json: { status: "connected", interval: 0, account: "alice" } };
    if (call.path === "/api/workspaces/initialize") return { json: { created: true, branch: "atlas/init", pull_request: { number: 1, url: "https://github.com/acme/repo/pull/1" } } };
    return undefined;
  });
  render(<JoinWorkspace onClose={() => undefined} onJoined={() => undefined} />);
  await userEvent.type(screen.getByLabelText(/Adresse du dépôt/), remote);
  await userEvent.click(screen.getByRole("button", { name: "Cloner et ouvrir" }));
  await userEvent.click(await screen.findByRole("button", { name: "Se connecter à GitHub" }));
  await userEvent.click(await screen.findByRole("button", { name: "Initialiser ce dépôt comme espace" }, { timeout: 3000 }));
  await userEvent.type(screen.getByLabelText(/^Nom/), "Maison");
  await userEvent.click(screen.getByRole("button", { name: "Proposer l'initialisation" }));
  await screen.findByText("Pull request créée");
  expect(fake.calls.find((call) => call.path === "/api/workspaces/initialize")?.body).toMatchObject({ github_flow: "f1" });
});
