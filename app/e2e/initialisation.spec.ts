import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { API, seriousViolations } from "./demo";
import { git, python, relay, test, trackWorkspace } from "./isolation";

// Plan 0038, point 2 (ADR 0083) : initialiser un dépôt existant depuis « Rejoindre un espace ».
// - Dépôts nus locaux sur le serveur principal (anna.k) : le dépôt local tient lieu d'hébergeur,
//   la proposition est fusionnée hors de l'application comme le ferait l'hébergeur.
// - Faux GitHub (127.0.0.1:8792) sur le serveur 8790 : connexion par le device flow, droits,
//   pull request. `https://github.com/e2e-atlas/<nom>.git` est redirigé par git vers un dépôt
//   nu du dossier de test (playwright.config.ts).
// L'oracle : docs/plans/0038-initialiser-un-depot-existant.md (point 2, critères 5 à 7) et
// docs/decisions/0083-initialiser-depuis-rejoindre.md.

const RATTACHEMENT = "http://127.0.0.1:8790";
const GITHUB_FOLDER = join(process.env.ATLAS_E2E_DATA!, "depots-github");
const TOKEN = "gho_jeton-du-device-flow"; // celui que rend core/tests/connections/fake_github.py

const unique = () => crypto.randomUUID().slice(0, 8);
const githubUrl = (name: string) => `https://github.com/e2e-atlas/${name}.git`;
const githubBare = (name: string) => join(GITHUB_FOLDER, `${name}.git`);
const refs = (bare: string) => git(bare, "for-each-ref", "--format=%(refname)");

/** Dépôt nu : vide, ou avec un premier commit fait des fichiers donnés (un dépôt déjà utilisé). */
function bareRepository(path: string, files?: Record<string, string>) {
  mkdirSync(dirname(path), { recursive: true });
  execFileSync("git", ["init", "--bare", "--quiet", "--initial-branch=main", path]);
  if (!files) return;
  const work = mkdtempSync(join(tmpdir(), "atlas-graine-"));
  try {
    git(work, "init", "--quiet", "--initial-branch=main");
    for (const [name, content] of Object.entries(files)) {
      mkdirSync(dirname(join(work, name)), { recursive: true });
      writeFileSync(join(work, name), content);
    }
    git(work, "add", "-A");
    git(work, "commit", "-qm", "Premier commit");
    git(work, "push", "--quiet", path, "main");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Un dépôt qui sert déjà à autre chose qu'Atlas. */
const CONTENT = { "README.md": "Pipelines de l'entrepôt.\n", "pipelines/ventes.py": "print('ventes')\n" };

/** Les écritures parties vers le serveur, hors synchronisation automatique (ADR 0049). */
function writes(page: Page) {
  const sent: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && path.startsWith("/api/") && !path.endsWith("/sync/auto")) sent.push(path);
  });
  return sent;
}

const panel = (page: Page) => page.getByRole("dialog", { name: "Rejoindre un espace" });
const cloneButton = (dialog: Locator) => dialog.getByRole("button", { name: "Cloner et ouvrir" });
const initializeButton = (dialog: Locator) => dialog.getByRole("button", { name: "Initialiser ce dépôt comme espace" });
const proposeButton = (dialog: Locator) => dialog.getByRole("button", { name: "Proposer l'initialisation" });

/** « Rejoindre un espace » depuis l'accueil, puis « Cloner et ouvrir » sur l'adresse. */
async function rejoin(page: Page, url: string) {
  await page.goto("/#/");
  await page.getByRole("button", { name: "Rejoindre un espace" }).click();
  const dialog = panel(page);
  await dialog.getByLabel(/^Adresse du dépôt/).fill(url);
  await cloneButton(dialog).click();
  return dialog;
}

type Fields = { name: string; id: string; sector?: string; entities?: string };
async function fill(dialog: Locator, fields: Fields) {
  await dialog.getByLabel(/^Nom/).fill(fields.name);
  await dialog.getByLabel(/^Identifiant/).fill(fields.id);
  await dialog.getByLabel("Secteur").fill(fields.sector ?? "");
  await dialog.getByLabel("Entités").fill(fields.entities ?? "");
}

/** Connexion GitHub par le device flow du faux GitHub, dans la fenêtre que l'app ouvre. */
async function connectGitHub(page: Page, dialog: Locator) {
  await dialog.getByRole("button", { name: "Se connecter à GitHub" }).click();
  await expect(dialog.getByRole("group", { name: "Connexion à GitHub" })).toContainText(/code sur GitHub/);
  const opened = page.waitForEvent("popup");
  await dialog.getByRole("button", { name: "Ouvrir GitHub" }).click();
  const popup = await opened;
  await popup.getByRole("link", { name: "Autoriser", exact: true }).click();
  await expect(popup.getByText("Autorisation enregistrée")).toBeVisible();
  await popup.close();
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("[S-0038-05] dépôt local sans atlas.yaml : l'initialisation est proposée, les champs sont validés, la proposition part sur atlas/init sans toucher à la branche principale, un second envoi rend la même proposition, et après fusion « Cloner et ouvrir » ouvre l'espace en référent", async ({ page, request }) => {
  test.setTimeout(120_000);
  const id = `init-${unique()}`;
  const root = mkdtempSync(join(tmpdir(), "atlas-init-"));
  trackWorkspace(id, root);
  const bare = join(root, "entrepot.git");
  bareRepository(bare, CONTENT);
  const main = git(bare, "rev-parse", "main");
  const sent = writes(page);

  // Le clonage réussit, mais le dépôt n'est pas un espace : le message reste, l'action s'ajoute.
  const dialog = await rejoin(page, bare);
  await expect(dialog.getByRole("alert")).toContainText("Ce dépôt n'est pas un espace Atlas");
  await expect(proposeButton(dialog)).toHaveCount(0);
  await initializeButton(dialog).click();
  await expect(dialog.getByRole("alert")).toContainText("Ce dépôt n'est pas un espace Atlas");
  await expect(initializeButton(dialog)).toHaveCount(0);

  // Nom vide et identifiant invalide : refusés sous leur champ, rien n'est envoyé.
  await proposeButton(dialog).click();
  await expect(dialog.getByLabel(/^Nom/)).toHaveAccessibleDescription("Le nom est requis.");
  await expect(dialog.getByLabel(/^Identifiant/)).toHaveAccessibleDescription(/De 2 à 64 caractères/);
  await dialog.getByLabel(/^Nom/).fill("Entrepôt Été");
  await expect(dialog.getByLabel(/^Identifiant/)).toHaveValue("entrepot-ete"); // dérivé, comme à la création
  await dialog.getByLabel(/^Identifiant/).fill("Entrepôt!");
  await proposeButton(dialog).click();
  await expect(dialog.getByLabel(/^Nom/)).not.toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByLabel(/^Identifiant/)).toHaveAccessibleDescription(/minuscules, chiffres et tirets/);
  expect(sent).toEqual(["/api/workspaces/join"]);
  expect(refs(bare)).toBe("refs/heads/main");
  expect(await seriousViolations(page)).toEqual([]); // le panneau, formulaire ouvert et en erreur

  // Champs valides : la proposition part, l'écran rend son lien et la consigne.
  await fill(dialog, { name: "Entrepôt Été", id, sector: "Distribution", entities: "perrault-fr, perrault-de" });
  await proposeButton(dialog).click();
  const result = dialog.getByRole("status").filter({ hasText: "Pull request créée" });
  await expect(result).toBeVisible();
  const link = result.getByRole("link", { name: "Ouvrir la pull request" });
  const address = await link.getAttribute("href");
  expect(address).toBe(`${bare}/atlas/proposals/1.json`); // la proposition du dépôt local, qui tient lieu de pull request
  await expect(result).toContainText("Fusionnez-la sur GitHub, puis cliquez « Cloner et ouvrir ».");
  await expect(proposeButton(dialog)).toHaveCount(0);
  await expect(cloneButton(dialog)).toBeEnabled();
  expect(await seriousViolations(page)).toEqual([]);

  // Dans le dépôt : atlas/init porte les deux fichiers et rien d'autre, main n'a pas bougé.
  expect(git(bare, "rev-parse", "main")).toBe(main);
  expect(refs(bare).split("\n")).toEqual(expect.arrayContaining(["refs/heads/atlas/init", "refs/heads/main"]));
  expect(git(bare, "rev-parse", "atlas/init^")).toBe(main);
  expect(git(bare, "diff", "--name-only", "main", "atlas/init").split("\n").sort()).toEqual(["atlas.yaml", "governance.yaml"]);
  const meta = git(bare, "show", "atlas/init:atlas.yaml");
  expect(meta).toContain(`id: ${id}`);
  expect(meta).toContain("name: Entrepôt Été");
  expect(meta).toContain("sector: Distribution");
  expect(meta).toContain("perrault-fr");
  expect(meta).toContain("perrault-de");
  expect(git(bare, "show", "atlas/init:governance.yaml")).toContain("account: anna.k");
  const head = git(bare, "rev-parse", "atlas/init");
  // Rien n'est inscrit au registre tant que l'espace n'est pas rejoint.
  const listed = (await (await request.get(`${API}/api/workspaces`)).json()) as { id: string }[];
  expect(listed.map((ws) => ws.id)).not.toContain(id);

  // Second envoi avant la fusion, depuis un panneau rouvert : la même proposition, pas une seconde.
  await dialog.getByRole("button", { name: "Fermer" }).click();
  await expect(dialog).toHaveCount(0);
  const again = await rejoin(page, bare);
  await initializeButton(again).click();
  await fill(again, { name: "Autre nom", id: `autre-${unique()}` });
  await proposeButton(again).click();
  const existing = again.getByRole("status").filter({ hasText: "Pull request existante" });
  await expect(existing.getByRole("link", { name: "Ouvrir la pull request" })).toHaveAttribute("href", address!);
  await expect(existing).toContainText("Fusionnez-la sur GitHub, puis cliquez « Cloner et ouvrir ».");
  expect(readdirSync(join(bare, "atlas", "proposals"))).toEqual(["1.json"]);
  expect(git(bare, "rev-parse", "atlas/init")).toBe(head);
  expect(git(bare, "rev-parse", "main")).toBe(main);

  // Fusion hors de l'application, comme le ferait l'hébergeur (ici le dépôt local).
  python(`import sys
from pathlib import Path
from skifer_atlas.githost.local import LocalHost
host=LocalHost(Path(sys.argv[1]))
pull=host.get_pull_request(1)
host.merge(pull.number, pull.head, "Fusion de l'initialisation", "Hors Atlas")`, bare);
  expect(git(bare, "show", "main:atlas.yaml")).toContain(`id: ${id}`);

  await cloneButton(again).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${id}/catalogue$`));
  await expect(page.locator(".sidebar-user")).toContainText("Référent d'annuaire");
  const joined = await (await request.get(`${API}/api/workspaces/${id}`)).json();
  expect(joined).toMatchObject({ id, name: "Entrepôt Été", git_remote: bare, account: "anna.k", role: "referent" });
});

test("[S-0038-06] refus de l'initialisation : fichier Atlas déjà présent, atlas.yaml invalide, dépôt vide, compte GitHub sans droit d'écriture ; un message chacun, aucune branche créée", async ({ page }) => {
  test.setTimeout(120_000);
  const root = mkdtempSync(join(tmpdir(), "atlas-init-refus-"));
  const name = `lecture-${unique()}`; // le faux GitHub refuse l'écriture sur « lecture-… »
  trackWorkspace(`jamais-${unique()}`, root, githubBare(name));
  const half = join(root, "a-moitie.git");
  const invalid = join(root, "invalide.git");
  const empty = join(root, "vide.git");
  bareRepository(half, { ...CONTENT, "governance.yaml": "members: []\n" });
  bareRepository(invalid, { ...CONTENT, "atlas.yaml": "ceci n'est pas : un espace : valide\n" });
  bareRepository(empty);
  bareRepository(githubBare(name), CONTENT);
  await relay(page, RATTACHEMENT);
  const sent = writes(page);
  const fields = { name: "Jamais créé", id: `jamais-${unique()}` };

  // Un atlas.yaml présent mais invalide : ce n'est pas un espace, et l'initialisation n'est pas proposée.
  const dialog = await rejoin(page, invalid);
  await expect(dialog.getByRole("alert")).toContainText("Ce dépôt n'est pas un espace Atlas");
  await expect(cloneButton(dialog)).toBeEnabled();
  await expect(initializeButton(dialog)).toHaveCount(0);
  expect(refs(invalid)).toBe("refs/heads/main");

  // Un seul des deux fichiers suffit à refuser (ADR 0083) : rien n'est modifié.
  await dialog.getByLabel(/^Adresse du dépôt/).fill(half);
  await cloneButton(dialog).click();
  await initializeButton(dialog).click();
  await fill(dialog, fields);
  await proposeButton(dialog).click();
  await expect(dialog.getByRole("alert")).toContainText("Espace déjà initialisé");
  await expect(dialog.getByRole("alert")).toContainText("Un fichier Atlas existe déjà sur la branche principale.");
  await expect(proposeButton(dialog)).toBeEnabled();
  expect(refs(half)).toBe("refs/heads/main");

  // Un dépôt vide : le message dit quoi faire à la place.
  await dialog.getByLabel(/^Adresse du dépôt/).fill(empty);
  await cloneButton(dialog).click();
  await initializeButton(dialog).click();
  await fill(dialog, fields);
  await proposeButton(dialog).click();
  await expect(dialog.getByRole("alert")).toContainText("Dépôt vide");
  await expect(dialog.getByRole("alert")).toContainText("Créez un espace dans Atlas, puis rattachez-le à ce dépôt depuis l’Administration.");
  expect(refs(empty)).toBe("");

  // GitHub : sans connexion, l'initialisation la demande ; une fois connecté, le compte n'a
  // que la lecture. L'écran le dit, et aucune branche n'est créée (critère 6).
  await dialog.getByLabel(/^Adresse du dépôt/).fill(githubUrl(name));
  await cloneButton(dialog).click();
  await initializeButton(dialog).click();
  await fill(dialog, fields);
  await proposeButton(dialog).click();
  await expect(dialog.getByRole("alert")).toContainText("GitHub demande une connexion");
  expect(refs(githubBare(name))).toBe("refs/heads/main");
  await connectGitHub(page, dialog); // l'initialisation reprend d'elle-même, avec le compte connecté
  const refusal = dialog.getByRole("alert").filter({ hasText: "Pas de droit d'écriture sur ce dépôt" });
  await expect(refusal).toContainText("Le compte connecté ne peut pas y pousser");
  await expect(refusal).not.toContainText(/gho_/);
  await expect(dialog.getByRole("link", { name: "Ouvrir la pull request" })).toHaveCount(0);
  await expect(proposeButton(dialog)).toBeEnabled();
  expect(refs(githubBare(name))).toBe("refs/heads/main");
  expect(existsSync(join(githubBare(name), "atlas"))).toBe(false);
  expect(sent.filter((path) => path === "/api/workspaces/initialize")).toHaveLength(4);
  expect(await seriousViolations(page)).toEqual([]);
});

test("[S-0038-07] [S-0038-05] dépôt GitHub privé : la connexion faite pour rejoindre sert à l'initialisation puis à l'adhésion sans redemander de code, et le jeton n'apparaît dans aucune réponse ni dans la page", async ({ page, request }) => {
  test.setTimeout(120_000);
  const id = `init-${unique()}`;
  const name = `prive-${unique()}`;
  const bare = githubBare(name);
  const url = githubUrl(name);
  trackWorkspace(id, bare);
  await relay(page, RATTACHEMENT);
  const sent = writes(page);
  const bodies: Promise<string>[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname.startsWith("/api/")) bodies.push(response.text().catch(() => ""));
  });

  // Sans connexion, GitHub ne montre pas un dépôt privé : ici le dépôt n'existe pas encore
  // pour git, et le clonage échoue pour de vrai.
  const dialog = await rejoin(page, url);
  await expect(dialog.getByRole("alert")).toContainText("Si le dépôt est privé, connectez-vous à GitHub");
  await expect(initializeButton(dialog)).toHaveCount(0);
  bareRepository(bare, CONTENT); // le dépôt devient lisible : c'est ce que donne la connexion
  const main = git(bare, "rev-parse", "main");

  // La connexion reprend l'adhésion : le dépôt se clone, mais ce n'est pas un espace.
  await connectGitHub(page, dialog);
  await expect(dialog.getByRole("alert")).toContainText("Ce dépôt n'est pas un espace Atlas");
  await initializeButton(dialog).click();
  await fill(dialog, { name: "Entrepôt privé", id, entities: "perrault-fr" });
  await proposeButton(dialog).click();
  const result = dialog.getByRole("status").filter({ hasText: "Pull request créée" });
  await expect(result.getByRole("link", { name: "Ouvrir la pull request" })).toHaveAttribute("href", `https://github.com/e2e-atlas/${name}/pull/1`);
  await expect(result).toContainText("Fusionnez-la sur GitHub, puis cliquez « Cloner et ouvrir ».");
  await expect(dialog.getByRole("button", { name: "Se connecter à GitHub" })).toHaveCount(0);
  await expect(dialog.getByRole("group", { name: "Connexion à GitHub" })).toHaveCount(0);

  // Le compte GitHub connecté devient référent ; main n'a pas bougé ; la pull request existe.
  expect(git(bare, "rev-parse", "main")).toBe(main);
  expect(git(bare, "diff", "--name-only", "main", "atlas/init").split("\n").sort()).toEqual(["atlas.yaml", "governance.yaml"]);
  expect(git(bare, "show", "atlas/init:governance.yaml")).toContain("account: julien.h");
  const pulls = await (await request.get(`http://127.0.0.1:8792/repos/e2e-atlas/${name}/pulls`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
  expect(pulls).toHaveLength(1);
  expect(pulls[0]).toMatchObject({ number: 1, state: "open", head: { ref: "atlas/init", sha: git(bare, "rev-parse", "atlas/init") } });

  // Fusion hors de l'application (le faux GitHub ne fusionne rien dans le dépôt), puis adhésion.
  const work = mkdtempSync(join(tmpdir(), "atlas-fusion-"));
  try {
    git(work, "clone", "--quiet", bare, ".");
    git(work, "merge", "--no-ff", "--quiet", "origin/atlas/init", "-m", "Fusion de la pull request n° 1");
    git(work, "push", "--quiet", "origin", "main");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  await cloneButton(dialog).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${id}/catalogue$`));
  await expect(page.locator(".sidebar-user")).toContainText("Référent d'annuaire");
  const joined = await (await request.get(`${RATTACHEMENT}/api/workspaces/${id}`)).json();
  expect(joined).toMatchObject({ id, git_remote: url, account: "julien.h", role: "referent" });

  // Un seul code demandé pour tout le parcours, et le jeton ne sort jamais du serveur.
  expect(sent.filter((path) => path === "/api/github/device")).toHaveLength(1);
  expect(sent.filter((path) => path === "/api/workspaces/initialize")).toHaveLength(1);
  const seen = (await Promise.all(bodies)).join("\n");
  expect(seen).toContain("atlas/init"); // les réponses ont bien été lues
  expect(`${seen}\n${await page.content()}`).not.toContain(TOKEN);
  expect(`${seen}\n${await page.content()}`).not.toMatch(/gho_/);
});
