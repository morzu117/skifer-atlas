import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type APIRequestContext, type Page, type Response } from "@playwright/test";
import { API, FAKE_DATABRICKS, seriousViolations } from "./demo";
import { AUTH_API, git, type isolatedDemo, relay, test, trackWorkspace } from "./isolation";
import { actionsOf, busy, BUSY, CONFIRM, confirmButton, doneBanner, home, LOSSES, namedDemo, openFromHome, openRemoval, refs } from "./retrait.gestes";

// Plan 0039 de bout en bout : « Retirer de ce poste », depuis le menu de la carte de l'accueil.
// L'oracle : docs/plans/0039-retirer-un-espace-de-ce-poste.md (spécification et critères 1 à 8),
// docs/decisions/0087-retirer-un-espace-de-ce-poste.md, le guide de style (10.0) et la maquette
// docs/design/screens/10.0-accueil-espaces.html.
// Chaque test retire un espace isolé (copie du dépôt de démonstration, ou espace créé à
// l'écran) ; le nom de l'espace est unique, pour viser sa seule carte. Le serveur principal
// (anna.k) range ses espaces dans `<ATLAS_E2E_DATA>/workspaces/<id>`.

const DATA = process.env.ATLAS_E2E_DATA!;
const SPACES = join(DATA, "workspaces");
const NEVER_ATTACHED = "Cet espace n'a jamais été rattaché à un dépôt : son historique sera perdu.";
const SECRET = /at-secret|rt-secret/;

const unique = () => crypto.randomUUID().slice(0, 8);
type Ws = Awaited<ReturnType<typeof isolatedDemo>>;

const registry = (root = DATA) => {
  const path = join(root, "workspaces.yaml");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};
const retired = (id: string, spaces = SPACES) => existsSync(spaces) ? readdirSync(spaces).filter((name) => name.startsWith(`.retire-${id}-`)) : [];

async function listed(request: APIRequestContext, id: string, server = API) {
  const spaces = (await (await request.get(`${server}/api/workspaces`)).json()) as { id: string }[];
  return spaces.some((space) => space.id === id);
}

/** L'espace n'existe plus sur ce poste : ni au registre, ni à l'API, ni sur le disque. */
async function expectGone(request: APIRequestContext, id: string, server = API, root = DATA) {
  expect(await listed(request, id, server)).toBe(false);
  expect(registry(root)).not.toContain(`id: ${id}`);
  const spaces = join(root, "workspaces");
  expect(existsSync(join(spaces, id))).toBe(false);
  expect(retired(id, spaces)).toEqual([]);
  const preview = await request.get(`${server}/api/workspaces/${id}/removal`);
  expect(preview.status()).toBe(404);
}

/** L'espace est intact : au registre, à l'API et sur le disque. */
async function expectKept(request: APIRequestContext, id: string, server = API, root = DATA) {
  expect(await listed(request, id, server)).toBe(true);
  expect(registry(root)).toContain(`id: ${id}`);
  expect(existsSync(join(root, "workspaces", id, "repo", "atlas.yaml"))).toBe(true);
}

/** Commits locaux sur la branche principale du clone, jamais poussés. */
function localCommits(id: string, count: number, spaces = SPACES) {
  const repo = join(spaces, id, "repo");
  for (let i = 1; i <= count; i += 1) {
    const commit = git(repo, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", `Travail local ${i}`);
    git(repo, "update-ref", "refs/heads/main", commit);
  }
  return git(repo, "rev-parse", "main");
}

/** Brouillon d'éditeur créé par « Nouveau concept ou KPI », jamais soumis. */
async function editorDraft(page: Page, ws: Ws, label: string, id: string) {
  await page.goto(`${ws.root}/catalogue`);
  await page.getByRole("link", { name: "Nouveau concept ou KPI" }).click();
  await page.getByRole("radio", { name: "Concept", exact: true }).check();
  await page.getByLabel(/^Libellé/).fill(label);
  await page.getByLabel(/^Identifiant/).fill(id);
  await page.getByLabel(/^Domaine/).selectOption("finance");
  await page.getByRole("button", { name: "Créer et ouvrir l'éditeur" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `${label} : v1 · brouillon` })).toBeVisible();
}

/** dbx-fr connecté par OAuth au faux Databricks, depuis « Mes connexions ». */
async function connectDatabricks(page: Page, ws: Ws) {
  await page.goto(`${ws.root}/connexions`);
  const row = page.getByRole("table", { name: "Points d'accès de l'espace" }).getByRole("row").filter({ hasText: "gold.finance" });
  const popup = page.waitForEvent("popup");
  await row.getByRole("button", { name: "Se connecter à Databricks · dbx-fr" }).click();
  const window = await popup;
  await expect(window.getByText(/Connexion réussie/)).toBeVisible();
  await window.close();
  await expect(row.getByRole("cell", { name: /^Connecté ?· ?session OAuth$/ })).toBeVisible();
}

/** Réponses de l'API reçues par la page, pour y chercher un secret (critère 8). */
function apiBodies(page: Page) {
  const bodies: Promise<string>[] = [];
  page.on("response", (response: Response) => {
    if (new URL(response.url()).pathname.startsWith("/api/")) bodies.push(response.text().catch(() => ""));
  });
  return async () => (await Promise.all(bodies)).join("\n");
}

test("[S-0039-01] sans perte, le menu puis « Retirer de ce poste » suffisent : la carte disparaît, le dossier et l'entrée du registre aussi, le dépôt distant est inchangé", async ({ page, request }) => {
  const name = `Retrait simple ${unique()}`;
  const ws = await namedDemo(request, name);
  const before = refs(ws.remote);
  await expectKept(request, ws.id);

  const dialog = await openRemoval(page, request, name, ws.api);
  await expect(dialog).toContainText(/Le dossier local, les tokens et les clefs \(\d+\) seront effacés de ce poste\./);
  await expect(dialog).toContainText(`Le dépôt ${ws.remote} n'est pas modifié ; l'espace reste rejoignable depuis « Rejoindre un espace ».`);
  await expect(dialog.getByText(LOSSES)).toHaveCount(0);
  await expect(dialog.getByLabel(CONFIRM)).toHaveCount(0);
  await expect(confirmButton(dialog)).toBeEnabled(); // sans perte, actif tout de suite
  expect(await seriousViolations(page)).toEqual([]);

  await confirmButton(dialog).click();
  await expect(dialog).toHaveCount(0);
  await expect(actionsOf(page, name)).toHaveCount(0);
  await expect(page.getByRole("list", { name: "Espaces" }).getByRole("link", { name: new RegExp(name) })).toHaveCount(0);
  const banner = doneBanner(page, name);
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(ws.remote); // l'adresse pour le rejoindre à nouveau
  await expect(banner).toContainText(/rejoindre/i);
  await expect(banner).not.toContainText("à révoquer à la main");
  await expect(banner).not.toContainText("dossier");
  expect(await seriousViolations(page)).toEqual([]);

  await expectGone(request, ws.id);
  expect(refs(ws.remote)).toBe(before);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Vos espaces de travail" })).toBeVisible();
  await expect(actionsOf(page, name)).toHaveCount(0);
});

test("[S-0039-02] commits non poussés : le dialogue les compte et exige le nom exact ; « Annuler » et un DELETE sans le bon nom ne changent rien", async ({ page, request }) => {
  const name = `Retrait commits ${unique()}`;
  const ws = await namedDemo(request, name);
  const before = refs(ws.remote);
  const local = localCommits(ws.id, 2);
  const preview = await (await request.get(`${ws.api}/removal`)).json();

  // Le serveur refuse sans le nom exact, avec ou sans corps, et ne modifie rien.
  for (const data of [undefined, {}, { confirm_name: name.toLowerCase() }, { confirm_name: ` ${name}` }]) {
    const refused = await request.delete(ws.api, data === undefined ? {} : { data });
    expect(refused.status(), JSON.stringify(data)).toBe(422);
    expect((await refused.json()).detail.code).toBe("confirmation_required");
  }
  await expectKept(request, ws.id);
  expect(await (await request.get(`${ws.api}/removal`)).json()).toEqual(preview);
  expect(git(join(SPACES, ws.id, "repo"), "rev-parse", "main")).toBe(local);
  expect(refs(ws.remote)).toBe(before);

  let dialog = await openRemoval(page, request, name, ws.api);
  const losses = dialog.getByRole("alert").filter({ hasText: LOSSES });
  await expect(losses).toContainText("2 commits non poussés");
  await expect(losses).not.toContainText("brouillon");
  await expect(losses).not.toContainText(NEVER_ATTACHED);
  const field = dialog.getByLabel(CONFIRM);
  await expect(confirmButton(dialog)).toBeDisabled();
  expect(await seriousViolations(page)).toEqual([]);

  // « Annuler » ferme le dialogue sans rien changer, même avec le nom saisi.
  await field.pressSequentially(name);
  await expect(confirmButton(dialog)).toBeEnabled();
  await dialog.getByRole("button", { name: "Annuler" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(actionsOf(page, name)).toBeVisible();
  await expectKept(request, ws.id);
  expect(git(join(SPACES, ws.id, "repo"), "rev-parse", "main")).toBe(local);

  // De nouveau : le champ est vide, le bouton reste inactif tant que le nom n'est pas exact.
  dialog = await openRemoval(page, request, name, ws.api);
  await expect(dialog.getByLabel(CONFIRM)).toHaveValue("");
  await expect(confirmButton(dialog)).toBeDisabled();
  await dialog.getByLabel(CONFIRM).pressSequentially(name.slice(0, -1));
  await expect(confirmButton(dialog)).toBeDisabled();
  await page.keyboard.type(name.slice(-1));
  await expect(confirmButton(dialog)).toBeEnabled();
  await page.keyboard.type(" ");
  await expect(confirmButton(dialog)).toBeDisabled();
  await page.keyboard.press("Backspace");
  await expect(confirmButton(dialog)).toBeEnabled();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(name.toLowerCase()); // la casse compte
  await expect(confirmButton(dialog)).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type(name);
  await expect(dialog.getByLabel(CONFIRM)).toHaveValue(name);
  await expect(confirmButton(dialog)).toBeEnabled();
  await confirmButton(dialog).click();

  await expect(dialog).toHaveCount(0);
  await expect(actionsOf(page, name)).toHaveCount(0);
  await expect(doneBanner(page, name)).toContainText(ws.remote);
  await expectGone(request, ws.id);
  expect(refs(ws.remote)).toBe(before); // les commits locaux n'ont pas été poussés
});

test("[S-0039-03] un brouillon non soumis de l'éditeur est annoncé par son libellé, et la confirmation par le nom est exigée", async ({ page, request }) => {
  const name = `Retrait brouillon ${unique()}`;
  const ws = await namedDemo(request, name);
  const label = `Clients fidèles ${unique()}`;
  await editorDraft(page, ws, label, `clients-fideles-${unique()}`);

  const dialog = await openRemoval(page, request, name, ws.api);
  const losses = dialog.getByRole("alert").filter({ hasText: LOSSES });
  await expect(losses).toContainText(label);
  await expect(losses).toContainText(/brouillons? non soumis/);
  await expect(losses).not.toContainText("commit");
  await expect(losses).not.toContainText(NEVER_ATTACHED);
  // Maquette 10.0 : « 1 brouillon non soumis : Revenu net ».
  await expect.soft(losses).toContainText(`1 brouillon non soumis : ${label}`);
  await expect(confirmButton(dialog)).toBeDisabled();
  await dialog.getByLabel(CONFIRM).pressSequentially(name);
  await expect(confirmButton(dialog)).toBeEnabled();
  await confirmButton(dialog).click();
  await expect(doneBanner(page, name)).toBeVisible();
  await expectGone(request, ws.id);
});

test("[S-0039-03] un espace créé sans dépôt est annoncé comme jamais rattaché ; le retrait exige son nom et le bandeau ne propose pas de le rejoindre", async ({ page, request }) => {
  const id = `jamais-rattache-${unique()}`;
  const name = `Jamais rattaché ${id.slice(-8)}`;
  trackWorkspace(id);
  await page.goto("/#/");
  await page.getByRole("button", { name: "Créer un espace" }).click();
  const create = page.getByRole("dialog", { name: "Créer un espace" });
  await create.getByLabel(/^Nom/).fill(name);
  await create.getByLabel(/^Identifiant/).fill(id);
  await create.getByRole("button", { name: "Créer l'espace" }).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${id}/catalogue$`));
  const commits = Number(git(join(SPACES, id, "repo"), "rev-list", "--count", "main"));
  expect(commits).toBeGreaterThan(0);

  const dialog = await openRemoval(page, request, name, `${API}/api/workspaces/${id}`);
  const losses = dialog.getByRole("alert").filter({ hasText: LOSSES });
  await expect(losses).toContainText(NEVER_ATTACHED);
  await expect(losses).toContainText(new RegExp(`${commits} commits? non poussés?`));
  await expect(dialog).not.toContainText("n'est pas modifié"); // aucun dépôt à conserver
  await expect(confirmButton(dialog)).toBeDisabled();
  expect(await seriousViolations(page)).toEqual([]);

  // Sans le nom exact, ni le bouton ni le serveur ne retirent l'espace.
  const refused = await request.delete(`${API}/api/workspaces/${id}`, { data: { confirm_name: id } });
  expect(refused.status()).toBe(422);
  expect((await refused.json()).detail.code).toBe("confirmation_required");
  await expectKept(request, id);

  await dialog.getByLabel(CONFIRM).pressSequentially(name);
  await confirmButton(dialog).click();
  const banner = doneBanner(page, name);
  await expect(banner).toBeVisible();
  await expect(banner).not.toContainText(/rejoindre/i);
  await expectGone(request, id);
});

test("[S-0039-04] [S-0039-08] le token d'un point d'accès connecté est révoqué chez la plateforme : le bandeau ne signale rien, et aucun secret n'apparaît", async ({ page, request }) => {
  const name = `Retrait révocation ${unique()}`;
  const ws = await namedDemo(request, name);
  const bodies = apiBodies(page);
  await connectDatabricks(page, ws);
  const preview = await (await request.get(`${ws.api}/removal`)).json();
  expect(preview.credentials).toEqual(["dbx-fr"]);

  const dialog = await openRemoval(page, request, name, ws.api);
  await expect(dialog).toContainText("Le dossier local, les tokens et les clefs (1) seront effacés de ce poste.");
  await expect(dialog.getByText(LOSSES)).toHaveCount(0);
  await expect(confirmButton(dialog)).toBeEnabled();
  const removal = page.waitForResponse((response) => response.request().method() === "DELETE" && response.url().endsWith(`/api/workspaces/${ws.id}`));
  await confirmButton(dialog).click();
  const result = await (await removal).json();
  expect(result).toMatchObject({ removed: true, revoked: ["dbx-fr"], revocation_failed: [], folder_left: false });

  const banner = doneBanner(page, name);
  await expect(banner).toBeVisible();
  await expect(banner).not.toContainText("à révoquer à la main");
  await expect(banner).not.toContainText("dossier");
  await expect(page.getByRole("alert")).toHaveCount(0); // ni bandeau d'avertissement ni erreur
  await expectGone(request, ws.id);

  // Critère 8 : ni l'aperçu, ni la réponse du retrait, ni la page ne portent de jeton.
  expect(JSON.stringify(preview)).not.toMatch(SECRET);
  expect(JSON.stringify(result)).not.toMatch(SECRET);
  expect(await bodies()).not.toMatch(SECRET);
  const seen = await page.evaluate(() => [document.documentElement.outerHTML, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].join("\n"));
  expect(seen).not.toMatch(SECRET);
});

test("[S-0039-05] retiré puis rejoint par « Rejoindre un espace », l'espace repart propre : ni brouillon, ni connexion de l'ancien passage", async ({ page, request }) => {
  test.setTimeout(90_000);
  const name = `Retrait puis retour ${unique()}`;
  const ws = await namedDemo(request, name);
  await connectDatabricks(page, ws);
  const label = `Brouillon oublié ${unique()}`;
  await editorDraft(page, ws, label, `brouillon-oublie-${unique()}`);
  expect((await (await request.get(`${ws.api}/editor/drafts`)).json()).length).toBe(1);

  const dialog = await openRemoval(page, request, name, ws.api);
  await expect(dialog.getByRole("alert").filter({ hasText: LOSSES })).toContainText(label);
  await dialog.getByLabel(CONFIRM).pressSequentially(name);
  await confirmButton(dialog).click();
  await expect(doneBanner(page, name)).toContainText(ws.remote);
  await expectGone(request, ws.id);

  // Le bandeau donne l'adresse ; on rejoint le même dépôt depuis l'accueil.
  await page.getByRole("button", { name: "Rejoindre un espace" }).click();
  const join_ = page.getByRole("dialog", { name: "Rejoindre un espace" });
  await join_.getByLabel(/^Adresse du dépôt/).fill(ws.remote);
  await join_.getByRole("button", { name: "Cloner et ouvrir" }).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${ws.id}/catalogue$`));
  await expect(page.getByRole("heading", { name: "Catalogue" })).toBeVisible();

  // Aucune connexion de l'ancien passage.
  await page.goto(`${ws.root}/connexions`);
  const row = page.getByRole("table", { name: "Points d'accès de l'espace" }).getByRole("row").filter({ hasText: "gold.finance" });
  await expect(row).toContainText("Jamais connecté");
  await expect(row.getByRole("button", { name: "Se connecter à Databricks · dbx-fr" })).toBeVisible();
  // Aucun brouillon, aucun identifiant au coffre, aucune perte.
  expect(await (await request.get(`${ws.api}/editor/drafts`)).json()).toEqual([]);
  // La synchronisation automatique des écrans ouverts (ADR 0049) peut tenir l'espace un instant.
  await expect.poll(() => busy(request, ws.api), { timeout: 30_000 }).toBe(false);
  const preview = await (await request.get(`${ws.api}/removal`)).json();
  expect(preview).toMatchObject({ name, attached: true, unpushed_commits: 0, drafts: [], credentials: [], losses: false, busy: false });
  const again = await openRemoval(page, request, name, ws.api);
  await expect(again.getByText(LOSSES)).toHaveCount(0);
  await expect(again).toContainText("Le dossier local, les tokens et les clefs (0) seront effacés de ce poste.");
  await expect(confirmButton(again)).toBeEnabled();
});

test("[S-0039-06] pendant une synchronisation en cours, le dialogue dit l'espace occupé, le bouton reste inactif et le serveur refuse (409), sans rien modifier", async ({ page, request }) => {
  test.setTimeout(120_000);
  const name = `Retrait occupé ${unique()}`;
  const ws = await namedDemo(request, name);
  const repo = join(SPACES, ws.id, "repo");
  // Une vraie synchronisation, ralentie : le dépôt distant tarde à répondre au fetch.
  git(repo, "config", "remote.origin.uploadpack", "sleep 20; git-upload-pack");
  const sync = request.post(`${ws.api}/sync`, { timeout: 90_000 });
  await expect.poll(() => busy(request, ws.api), { timeout: 15_000 }).toBe(true);

  const dialog = await openRemoval(page, request, name);
  await expect(dialog.getByRole("alert").filter({ hasText: BUSY })).toBeVisible();
  await expect(confirmButton(dialog)).toBeDisabled();
  const refused = await request.delete(ws.api, { data: { confirm_name: name } });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).detail.code).toBe("workspace_busy");
  await expectKept(request, ws.id);
  await dialog.getByRole("button", { name: "Annuler" }).click();

  // La synchronisation finie, le retrait passe.
  expect((await sync).ok()).toBe(true);
  git(repo, "config", "--unset", "remote.origin.uploadpack");
  // Les lectures lancées pendant la synchronisation (propositions de l'accueil) ont été
  // ralenties elles aussi : l'accueil rechargé, on attend que plus rien ne tienne l'espace.
  await home(page, request, name, ws.api);
  const after = await openFromHome(page, name);
  await expect(after.getByText(BUSY)).toHaveCount(0);
  await expect(confirmButton(after)).toBeEnabled();
  await confirmButton(after).click();
  await expect(doneBanner(page, name)).toBeVisible();
  await expectGone(request, ws.id);
});

test("[S-0039-06] la simple lecture des propositions par l'accueil n'est ni une synchronisation ni une comparaison : elle ne rend pas l'espace occupé", async ({ page, request }) => {
  test.setTimeout(90_000);
  // Le dépôt distant tarde à répondre (8 s), comme un hébergeur lent : la carte de l'accueil
  // lit les propositions en attente par un `git fetch`, sous le verrou du clone. Aucune
  // synchronisation ni comparaison n'est lancée.
  const name = `Retrait lecture ${unique()}`;
  const ws = await namedDemo(request, name);
  git(join(SPACES, ws.id, "repo"), "config", "remote.origin.uploadpack", "sleep 8; git-upload-pack");
  const dialog = await openRemoval(page, request, name);
  await expect(dialog).toContainText("n'est pas modifié");
  await expect(dialog.getByText(BUSY)).toHaveCount(0);
  await expect(confirmButton(dialog)).toBeEnabled();
  await confirmButton(dialog).click();
  await expect(doneBanner(page, name)).toBeVisible({ timeout: 20_000 });
  await expectGone(request, ws.id);
});

test("[S-0039-06] pendant une comparaison en cours, le dialogue dit l'espace occupé, le bouton reste inactif et le serveur refuse (409), sans rien modifier", async ({ page, request }) => {
  test.setTimeout(120_000);
  // Serveur 8793 : sans données de comparaison locales, la comparaison interroge dbx-fr sur le
  // faux Databricks, qui retient la requête (« RUNNING ») tant que `hold` est vrai.
  const name = `Retrait comparaison ${unique()}`;
  const ws = await namedDemo(request, name, AUTH_API);
  await relay(page, AUTH_API);
  try {
    await page.goto(`${ws.root}/comparaison`);
    await page.getByRole("checkbox", { name: /nordis-es/ }).uncheck();
    await page.getByRole("checkbox", { name: /nordis-de/ }).uncheck();
    await expect(page.getByText("Connexion requise", { exact: true })).toBeVisible();
    const opened = page.waitForEvent("popup");
    await page.getByRole("button", { name: "Se connecter à dbx-fr" }).click();
    const popup = await opened;
    await expect(popup.getByText(/Connexion réussie/)).toBeVisible();
    await popup.close();
    await expect(page.getByText("Connexion requise", { exact: true })).toHaveCount(0);
    expect((await request.post(`${FAKE_DATABRICKS}/__test__/configure`, { data: { hold: true } })).ok()).toBe(true);
    const started = page.waitForResponse((r) => r.url().endsWith(`/api/workspaces/${ws.id}/comparisons`) && r.request().method() === "POST");
    await page.getByRole("button", { name: /Lancer la comparaison|Relancer/ }).click();
    expect((await started).status()).toBe(202);
    await expect.poll(() => busy(request, ws.api), { timeout: 15_000 }).toBe(true);

    const dialog = await openRemoval(page, request, name); // occupé : rien à attendre
    await expect(dialog.getByRole("alert").filter({ hasText: BUSY })).toBeVisible();
    await expect(confirmButton(dialog)).toBeDisabled();
    const refused = await request.delete(ws.api, { data: { confirm_name: name } });
    expect(refused.status()).toBe(409);
    expect((await refused.json()).detail.code).toBe("workspace_busy");
    await expectKept(request, ws.id, AUTH_API, join(DATA, "auth"));
    await dialog.getByRole("button", { name: "Annuler" }).click();

    // La comparaison finie, le retrait passe.
    expect((await request.post(`${FAKE_DATABRICKS}/__test__/configure`, { data: { hold: false } })).ok()).toBe(true);
    // L'écran de comparaison quitté, ses dernières requêtes (synchronisation automatique)
    // peuvent encore tenir l'espace un instant : on attend qu'il soit libre.
    await home(page, request, name, ws.api);
    const after = await openFromHome(page, name);
    await expect(confirmButton(after)).toBeEnabled();
    await confirmButton(after).click();
    await expect(doneBanner(page, name)).toBeVisible();
    await expectGone(request, ws.id, AUTH_API, join(DATA, "auth"));
  } finally {
    await request.post(`${FAKE_DATABRICKS}/__test__/configure`, { data: { hold: false } });
  }
});

test("[S-0039-07] un dossier impossible à supprimer n'empêche ni le retrait de l'accueil ni une nouvelle adhésion au même dépôt", async ({ page, request }) => {
  test.setTimeout(90_000);
  const name = `Retrait dossier ${unique()}`;
  const ws = await namedDemo(request, name);
  // Un sous-dossier sans droit d'écriture : son contenu ne peut pas être effacé, comme un
  // fichier tenu ouvert par un autre programme sous Windows.
  const stuck = join(SPACES, ws.id, "tenu");
  mkdirSync(stuck);
  writeFileSync(join(stuck, "ouvert.txt"), "tenu par un autre programme\n");
  chmodSync(stuck, 0o555);
  try {
    const dialog = await openRemoval(page, request, name, ws.api);
    await expect(confirmButton(dialog)).toBeEnabled();
    await confirmButton(dialog).click();
    await expect(dialog).toHaveCount(0);
    await expect(actionsOf(page, name)).toHaveCount(0);
    const banner = page.getByRole("alert").filter({ hasText: `Espace « ${name} » retiré de ce poste.` });
    await expect(banner).toContainText("Un dossier est resté sur le disque.");
    expect(await listed(request, ws.id)).toBe(false);
    expect(registry()).not.toContain(`id: ${ws.id}`);

    // Le même dépôt se rejoint aussitôt.
    await page.getByRole("button", { name: "Rejoindre un espace" }).click();
    const join_ = page.getByRole("dialog", { name: "Rejoindre un espace" });
    await join_.getByLabel(/^Adresse du dépôt/).fill(ws.remote);
    await join_.getByRole("button", { name: "Cloner et ouvrir" }).click();
    await expect(page).toHaveURL(new RegExp(`#/w/${ws.id}/catalogue$`));
    await expect(page.getByRole("heading", { name: "Catalogue" })).toBeVisible();
    expect(existsSync(join(SPACES, ws.id, "tenu"))).toBe(false); // l'ancien dossier ne revient pas
  } finally {
    for (const left of [ws.id, ...retired(ws.id)].map((entry) => join(SPACES, entry, "tenu"))) {
      if (existsSync(left)) chmodSync(left, 0o755);
    }
    for (const left of retired(ws.id)) rmSync(join(SPACES, left), { recursive: true, force: true });
  }
});
