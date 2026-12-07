import { expect } from "@playwright/test";
import { seriousViolations } from "./demo";
import { git, test } from "./isolation";
import {
  addEntity,
  blob,
  confirmEntity,
  entities,
  entityField,
  entityItem,
  HINT,
  localRepo,
  metaEntities,
  NEW,
  nordis,
  openAdmin,
  refs,
  save,
  saveAndWait,
  typeAndSaveEntity,
  typeEntity,
} from "./entites.gestes";

// Plan 0041 de bout en bout (ADR 0089) : ajouter une entité depuis l'Administration, par la
// proposition de gouvernance. Chaque test a sa copie isolée de Groupe Nordis, sur le serveur
// de julien.h. Oracle : docs/plans/0041-ajouter-une-entite.md, critères 1 à 6.

// Adhésion à la copie isolée (clone et index) puis fusion : plus de 30 s sur un poste chargé.
test.describe.configure({ timeout: 60_000 });

const nav = (page: import("@playwright/test").Page) => page.getByRole("navigation", { name: "Navigation de l'espace" });

test("[S-0041-01] [S-0041-05] référent seul : « + Entité », identifiant tapé, enregistrement fusionné ; atlas.yaml liste l'entité après les autres, le reste à l'octet près", async ({ page, request }) => {
  const ws = await nordis(request);
  const before = blob(ws.remote, "main", "atlas.yaml");
  const governanceBefore = (await (await request.get(`${ws.api}/admin`)).json()).governance;
  const commit = git(ws.remote, "rev-parse", "main");
  await openAdmin(page, ws);
  await expect(page.getByText("Vous êtes le seul référent de l'espace")).toBeVisible();
  // Les entités de l'espace, en mono.
  for (const id of metaEntities(before)) await expect(entityItem(page, id).locator("code")).toHaveText(id);
  await expect(save(page)).toBeDisabled();

  await typeEntity(page, NEW);
  await expect(entityField(page)).toHaveAccessibleDescription(HINT);
  expect(await seriousViolations(page)).toEqual([]);
  await confirmEntity(page).click();
  await expect(entityItem(page, NEW).getByText("Nouvelle", { exact: true })).toBeVisible();
  // Aucun autre changement que l'entité : l'enregistrement est possible (critère 5).
  await expect(save(page)).toBeEnabled();
  await expect(save(page)).toHaveText("Enregistrer et fusionner");
  const saved = await saveAndWait(page);
  expect(saved.merged).toBe(true);
  await expect(page.getByText(`Paramètres enregistrés : proposition n° ${saved.id} fusionnée sans revue.`)).toBeVisible();
  await expect(page.getByText(/aucune modification/i)).toHaveCount(0);

  // Relu sur la branche principale : l'entité est là, sans badge, et rien n'est plus à enregistrer.
  await expect(entityItem(page, NEW)).toBeVisible();
  await expect(entityItem(page, NEW).getByText("Nouvelle", { exact: true })).toHaveCount(0);
  await expect(save(page)).toBeDisabled();
  const after = blob(ws.remote, "main", "atlas.yaml");
  expect(metaEntities(after)).toEqual([...metaEntities(before), NEW]);
  expect(after.replace(new RegExp(`^- ${NEW}\\n`, "m"), "")).toBe(before);
  // atlas.yaml est dans le commit fusionné, avec governance.yaml (ADR 0089) ; la gouvernance relue est inchangée.
  expect(git(ws.remote, "diff", "--name-only", commit, "main").split("\n")).toContain("atlas.yaml");
  expect((await (await request.get(`${ws.api}/admin`)).json()).governance).toEqual(governanceBefore);
  await page.reload();
  await expect(entityItem(page, NEW)).toBeVisible();
});

test("[S-0041-01] liste compacte d'atlas.yaml (celle de l'exemple) : l'entité s'ajoute en fin de liste, le reste du fichier à l'octet près", async ({ page, request }) => {
  const ws = await nordis(request, { compact: true });
  const before = blob(ws.remote, "main", "atlas.yaml");
  expect(before).toContain("entities: [nordis-fr, nordis-de, nordis-es]\n");
  await openAdmin(page, ws);
  await typeEntity(page, NEW);
  await confirmEntity(page).click();
  const saved = await saveAndWait(page);
  expect(saved.merged).toBe(true);
  const after = blob(ws.remote, "main", "atlas.yaml");
  expect(metaEntities(after)).toEqual(["nordis-fr", "nordis-de", "nordis-es", NEW]);
  expect(after.replace(new RegExp(`,\\s*${NEW}(?=\\s*\\])`), "")).toBe(before);
});

test("[S-0041-02] après la fusion, « Créer une déclinaison » sur la fiche d'un KPI propose la nouvelle entité, et la déclinaison se crée", async ({ page, request }) => {
  const ws = await nordis(request);
  await openAdmin(page, ws);
  await typeEntity(page, NEW);
  await confirmEntity(page).click();
  expect((await saveAndWait(page)).merged).toBe(true);

  // Sans recharger l'app : Catalogue, puis la fiche de Revenu net, onglet Déclinaisons.
  await nav(page).getByRole("link", { name: /^Catalogue/ }).click();
  await page.getByRole("table", { name: "Concepts et KPI" }).getByRole("link", { name: "Revenu net", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Revenu net" })).toBeVisible();
  await page.getByRole("navigation", { name: "Onglets de la fiche" }).getByRole("button", { name: /Déclinaisons/ }).click();
  await page.getByRole("link", { name: "Créer une déclinaison" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Nouvelle déclinaison de revenu-net" })).toBeVisible();
  const entity = page.getByLabel(/^Entité/);
  // nordis-fr, nordis-de et nordis-es ont déjà leur déclinaison de Revenu net.
  await expect(entity.locator("option")).toHaveText(["Choisir…", NEW]);
  await entity.selectOption(NEW);
  await page.getByLabel(/^Justification/).fill("Règle italienne différente.");
  await page.getByRole("button", { name: "Créer et ouvrir l'éditeur" }).click();
  await expect(page).toHaveURL(new RegExp(`editeur\\?from=revenu-net--${NEW}$`));
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(`Revenu net · ${NEW} : v1 · brouillon`) })).toBeVisible();
  const draft = await (await request.get(`${ws.api}/editor/documents/revenu-net--${NEW}`)).json();
  expect(draft.document).toMatchObject({ kind: "variant", data_product: { id: `revenu-net--${NEW}` }, entity: NEW, variant_of: { id: "revenu-net" } });
});

test("[S-0041-03] [S-0041-05] avec un autre référent, l'entité seule crée une proposition ouverte : justification « Entité « … » ajoutée. », atlas.yaml parmi les fichiers modifiés", async ({ page, request }) => {
  const ws = await nordis(request, { secondReferent: true, compact: true });
  const before = blob(ws.remote, "main", "atlas.yaml");
  const main = git(ws.remote, "rev-parse", "main");
  const heads = () => git(ws.remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
  const headsBefore = heads();
  await openAdmin(page, ws);
  await expect(page.getByText("Vous êtes le seul référent de l'espace")).toHaveCount(0);
  await typeEntity(page, NEW);
  await confirmEntity(page).click();
  await expect(save(page)).toBeEnabled();
  await expect(save(page)).toHaveText("Enregistrer et créer la proposition");
  const saved = await saveAndWait(page);
  expect(saved.merged).toBe(false);
  await expect(page.getByText(`Proposition n° ${saved.id} ouverte : elle attend la revue d'un autre référent.`)).toBeVisible();
  await expect(page.getByText(/aucune modification/i)).toHaveCount(0);
  // La branche principale n'a pas bougé.
  expect(git(ws.remote, "rev-parse", "main")).toBe(main);
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(before);

  await page.getByRole("link", { name: "Voir la proposition" }).click();
  await expect(page).toHaveURL(new RegExp(`propositions\\?n=${saved.id}&status=open&domain=tous$`));
  await expect(page.getByRole("heading", { name: /Gouvernance de l'espace/, level: 2 })).toBeVisible();
  const main_ = page.getByRole("main");
  await expect(main_).toContainText("Paramètres modifiés depuis l'administration de l'espace :");
  await expect(main_).toContainText(`Entité « ${NEW} » ajoutée.`);
  await expect(main_.getByText(/Fichiers modifiés/)).toContainText("atlas.yaml");
  expect(await seriousViolations(page)).toEqual([]);

  // La proposition porte atlas.yaml, l'entité en fin de liste et le reste inchangé.
  const detail = await (await request.get(`${ws.api}/proposals/${saved.id}`)).json();
  expect(detail.justification).toContain(`Entité « ${NEW} » ajoutée.`);
  const branch = heads().filter((ref) => !headsBefore.includes(ref));
  expect(branch).toHaveLength(1);
  const proposed = blob(ws.remote, branch[0], "atlas.yaml");
  expect(metaEntities(proposed)).toEqual([...metaEntities(before), NEW]);
  expect(proposed.replace(new RegExp(`,\\s*${NEW}(?=\\s*\\])`), "")).toBe(before);
  expect(git(ws.remote, "diff", "--name-only", `main...${branch[0]}`).split("\n")).toContain("atlas.yaml");
});

test("[S-0041-04] identifiants invalides refusés à la saisie, et par l'API en 422 invalid_entity sans branche ni proposition", async ({ page, request }) => {
  const ws = await nordis(request);
  await openAdmin(page, ws);
  await addEntity(page).click();
  const field = entityField(page);
  const cases: [string, RegExp][] = [
    ["Nordis-IT", /minuscules/i], // majuscules
    ["nordis it", /minuscules/i], // espace
    ["nordis-fr", /déjà/i], // déjà présent
    ["groupe", /réserv/i], // réservé à l'entité « Groupe » des membres
  ];
  for (const [typed, message] of cases) {
    await field.fill("");
    await field.click();
    await page.keyboard.type(typed);
    await expect(field, typed).toHaveAttribute("aria-invalid", "true");
    await expect(field, typed).toHaveAccessibleDescription(message);
    await expect(confirmEntity(page), typed).toBeDisabled();
    await expect(save(page), typed).toBeDisabled();
  }
  expect(await seriousViolations(page)).toEqual([]);
  // Une entité ajoutée mais pas encore enregistrée compte aussi comme déjà présente.
  await field.fill("");
  await field.click();
  await page.keyboard.type(NEW);
  await confirmEntity(page).click();
  await addEntity(page).click();
  await entityField(page).click();
  await page.keyboard.type(NEW);
  await expect(entityField(page)).toHaveAttribute("aria-invalid", "true");
  await expect(entityField(page)).toHaveAccessibleDescription(/déjà/i);
  await expect(confirmEntity(page)).toBeDisabled();

  // Par l'API : rien n'est écrit, ni sur le distant ni dans les branches du clone.
  const remoteRefs = refs(ws.remote);
  const localRefs = refs(localRepo(ws), "refs/heads");
  const count = async () => ((await (await request.get(`${ws.api}/proposals?status=all`)).json()) as unknown[]).length;
  const proposalsBefore = await count();
  const admin = await (await request.get(`${ws.api}/admin`)).json();
  for (const added of [["Nordis-IT"], ["nordis it"], ["nordis-fr"], ["groupe"], [NEW, NEW], ["a"]]) {
    const response = await request.post(`${ws.api}/admin/governance`, { data: { governance: admin.governance, base_digest: admin.base_digest, entities_added: added } });
    expect(response.status(), JSON.stringify(added)).toBe(422);
    const body = await response.json();
    expect(body.detail.code, JSON.stringify(added)).toBe("invalid_entity");
    expect(body.detail.message, JSON.stringify(added)).toContain(added[0]);
  }
  expect(refs(ws.remote)).toBe(remoteRefs);
  expect(refs(localRepo(ws), "refs/heads")).toBe(localRefs);
  expect(await count()).toBe(proposalsBefore);
});

test("[S-0041-06] « Annuler » retire une entité ajoutée et non enregistrée ; une entité ajoutée est tout de suite proposée dans le formulaire d'un membre", async ({ page, request }) => {
  const ws = await nordis(request);
  const before = blob(ws.remote, "main", "atlas.yaml");
  await openAdmin(page, ws);
  await typeEntity(page, NEW);
  await confirmEntity(page).click();
  const item = entityItem(page, NEW);
  await expect(item.getByText("Nouvelle", { exact: true })).toBeVisible();
  await expect(save(page)).toBeEnabled();
  await item.getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(item).toHaveCount(0);
  await expect(save(page)).toBeDisabled();
  // Le champ fermé sans « Ajouter » n'ajoute rien non plus.
  await typeEntity(page, "nordis-pt");
  await entities(page).getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(entityField(page)).toHaveCount(0);
  await expect(entityItem(page, "nordis-pt")).toHaveCount(0);
  await expect(save(page)).toBeDisabled();
  // Quitter l'écran ne demande rien : il n'y a plus rien à enregistrer.
  await nav(page).getByRole("link", { name: /^Propositions/ }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "Propositions" })).toBeVisible();
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(before);

  // Entité ajoutée, pas encore enregistrée : le formulaire d'un nouveau membre la propose.
  await page.goto(`${ws.root}/administration`);
  await typeEntity(page, NEW);
  await confirmEntity(page).click();
  await page.getByRole("button", { name: "Inviter", exact: true }).click();
  const invite = page.getByRole("group", { name: "Nouveau membre" });
  const entity = invite.getByLabel(/^Entité/);
  await expect(entity.locator("option", { hasText: new RegExp(`^${NEW}$`) })).toHaveCount(1);
  await invite.getByLabel(/^Nom/).fill("Lucia B.");
  await invite.getByLabel("Compte sur l'hébergeur Git").fill("lucia.b");
  await entity.selectOption(NEW);
  await invite.getByRole("button", { name: "Ajouter le membre" }).click();
  const saved = await saveAndWait(page);
  expect(saved.merged).toBe(true);
  const admin = await (await request.get(`${ws.api}/admin`)).json();
  expect(admin.entities).toEqual([...metaEntities(before), NEW]);
  expect(admin.governance.members.find((m: { account: string }) => m.account === "lucia.b")).toMatchObject({ entity: NEW });
});

test("[S-0041-01] [S-0041-04] Chromium : saisie au clavier validée à la frappe, corrigée, ajoutée puis fusionnée", async ({ page, request }) => {
  await typeAndSaveEntity(page, request);
});
