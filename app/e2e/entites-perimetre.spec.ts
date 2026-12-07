import { expect } from "@playwright/test";
import { seriousViolations } from "./demo";
import { git, test } from "./isolation";
import {
  addEntity,
  blob,
  entities,
  entityField,
  entityItem,
  localRepo,
  NEW,
  nordis,
  openAdmin,
  refs,
  save,
  saveAndWait,
  typeEntity,
} from "./entites.gestes";
import {
  applyEntity,
  changedLines,
  editEntity,
  JUSTIFICATION,
  labelField,
  NAME,
  nameAndPerimeterMerged,
  parsedEntities,
  PERIMETER,
  perimeterField,
  typeInto,
} from "./entites-perimetre.gestes";

// Plan 0044, point 1, de bout en bout (ADR 0092) : nom lisible et périmètre d'une entité,
// saisis dans l'Administration et écrits dans `atlas.yaml` par la proposition de gouvernance.
// Chaque test a sa copie isolée de Groupe Nordis, sur le serveur de julien.h (8795), seul
// référent. Le périmètre en comparaison est dans comparaison-perimetre.spec.ts.
// Oracle : docs/plans/0044-entites-nom-et-perimetre.md, critères 1, 2 et 5.

// Adhésion à la copie isolée (clone et index) puis fusion : plus de 30 s sur un poste chargé.
test.describe.configure({ timeout: 60_000 });

test("[S-0044-01] identifiants seuls (liste en bloc) : un domaine ajouté et fusionné laisse atlas.yaml identique à l'octet près", async ({ page, request }) => {
  const ws = await nordis(request);
  const before = blob(ws.remote, "main", "atlas.yaml");
  expect(parsedEntities(before)).toEqual(["nordis-fr", "nordis-de", "nordis-es"]);
  const commit = git(ws.remote, "rev-parse", "main");
  // Lu comme avant : les trois identifiants, sans nom ni périmètre.
  const admin = await (await request.get(`${ws.api}/admin`)).json();
  expect(admin.entities).toEqual(["nordis-fr", "nordis-de", "nordis-es"]);
  await openAdmin(page, ws);
  for (const id of ["nordis-fr", "nordis-de", "nordis-es"]) {
    await expect(entityItem(page, id).locator("code")).toHaveText(id);
    await expect(entityItem(page, id)).not.toContainText("·");
  }

  await page.getByRole("button", { name: "Domaine", exact: true }).click();
  const form = page.getByRole("group", { name: "Nouveau domaine" });
  await form.getByRole("textbox", { name: /Libellé/ }).fill("Achats");
  await form.getByRole("button", { name: "Ajouter le domaine" }).click();
  const saved = await saveAndWait(page);
  expect(saved.merged).toBe(true);
  await expect(page.getByText(`Paramètres enregistrés : proposition n° ${saved.id} fusionnée sans revue.`)).toBeVisible();

  expect(git(ws.remote, "rev-parse", "main")).not.toBe(commit);
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(before);
  expect(git(ws.remote, "diff", "--name-only", commit, "main").split("\n")).not.toContain("atlas.yaml");
});

test("[S-0044-01] identifiants seuls (liste compacte de l'exemple) : un domaine ajouté et fusionné laisse atlas.yaml identique à l'octet près", async ({ page, request }) => {
  const ws = await nordis(request, { compact: true });
  const before = blob(ws.remote, "main", "atlas.yaml");
  expect(before).toContain("entities: [nordis-fr, nordis-de, nordis-es]\n");
  const commit = git(ws.remote, "rev-parse", "main");
  await openAdmin(page, ws);
  await page.getByRole("button", { name: "Domaine", exact: true }).click();
  const form = page.getByRole("group", { name: "Nouveau domaine" });
  await form.getByRole("textbox", { name: /Libellé/ }).fill("Achats");
  await form.getByRole("button", { name: "Ajouter le domaine" }).click();
  expect((await saveAndWait(page)).merged).toBe(true);
  expect(git(ws.remote, "rev-parse", "main")).not.toBe(commit);
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(before);
});

test("[S-0044-02] Chromium : « Modifier » sur nordis-de, nom et périmètre tapés au clavier, fusionnés ; forme objet pour nordis-de seulement, justification rédigée", async ({ page, request }) => {
  const { ws } = await nameAndPerimeterMerged(page, request);
  // Relu sur `main` : le nom s'affiche dans la liste, et « Modifier » reprend les valeurs enregistrées.
  await expect(entityItem(page, "nordis-de")).toContainText(NAME);
  await expect(save(page)).toBeDisabled();
  await page.reload();
  await expect(entityItem(page, "nordis-de")).toContainText(NAME);
  await editEntity(page, "nordis-de").click();
  await expect(labelField(page)).toHaveValue(NAME);
  await expect(perimeterField(page)).toHaveValue(PERIMETER);
  expect(await seriousViolations(page)).toEqual([]);
  const admin = await (await request.get(`${ws.api}/admin`)).json();
  expect(admin.entities).toEqual(["nordis-fr", "nordis-de", "nordis-es"]);
  expect(admin.entity_details).toEqual([{ id: "nordis-fr" }, { id: "nordis-de", label: NAME, perimeter: [PERIMETER] }, { id: "nordis-es" }]);
});

test("[S-0044-02] liste compacte de l'exemple : la forme objet remplace nordis-de seulement, le reste à l'octet près", async ({ page, request }) => {
  const ws = await nordis(request, { compact: true });
  const before = blob(ws.remote, "main", "atlas.yaml");
  await openAdmin(page, ws);
  await editEntity(page, "nordis-de").click();
  await typeInto(page, labelField(page), NAME);
  await typeInto(page, perimeterField(page), PERIMETER);
  await applyEntity(page).click();
  const saved = await saveAndWait(page);
  expect(saved.merged).toBe(true);
  const after = blob(ws.remote, "main", "atlas.yaml");
  expect(parsedEntities(after)).toEqual(["nordis-fr", { id: "nordis-de", label: NAME, perimeter: [PERIMETER] }, "nordis-es"]);
  // Sans l'objet de nordis-de, rendu à son identifiant, le fichier est celui d'avant.
  expect(after.replace(/\{[^{}]*\}/, "nordis-de")).toBe(before);
  const detail = await (await request.get(`${ws.api}/proposals/${saved.id}`)).json();
  expect(detail.justification).toContain(JUSTIFICATION);
});

test("[S-0044-02] « + Entité » propose le nom et le périmètre : l'entité ajoutée est écrite sous forme objet, en fin de liste", async ({ page, request }) => {
  const ws = await nordis(request);
  const before = blob(ws.remote, "main", "atlas.yaml");
  await openAdmin(page, ws);
  await typeEntity(page, NEW);
  await expect(labelField(page)).toBeVisible();
  await expect(perimeterField(page)).toBeVisible();
  await typeInto(page, labelField(page), "Nordis Italie");
  await typeInto(page, perimeterField(page), "entite:equals:IT");
  await entities(page).getByRole("button", { name: "Ajouter", exact: true }).click();
  await expect(entityItem(page, NEW).getByText("Nouvelle", { exact: true })).toBeVisible();
  await expect(entityItem(page, NEW)).toContainText("Nordis Italie");
  const saved = await saveAndWait(page);
  expect(saved.merged).toBe(true);
  const after = blob(ws.remote, "main", "atlas.yaml");
  expect(parsedEntities(after)).toEqual(["nordis-fr", "nordis-de", "nordis-es", { id: NEW, label: "Nordis Italie", perimeter: ["entite:equals:IT"] }]);
  // Les entrées existantes restent des identifiants, à l'octet près : seule une ligne s'ajoute.
  const lines = after.split("\n");
  const added = lines.findIndex((line) => line.includes(NEW));
  expect([...lines.slice(0, added), ...lines.slice(added + 1)].join("\n")).toBe(before);
  const detail = await (await request.get(`${ws.api}/proposals/${saved.id}`)).json();
  expect(detail.justification).toContain(`Entité « ${NEW} » ajoutée.`);
  expect(detail.justification).toContain(`Entité « ${NEW} » : nom « Nordis Italie », périmètre entite:equals:IT.`);
});

test("[S-0044-05] périmètre mal formé refusé à la saisie ; par l'API, 422 sans branche ni proposition", async ({ page, request }) => {
  const ws = await nordis(request);
  const before = blob(ws.remote, "main", "atlas.yaml");
  await openAdmin(page, ws);
  await editEntity(page, "nordis-de").click();
  const field = perimeterField(page);
  for (const typed of ["entite=DE", "entite:equal:DE", "entite:equals:", "entite:between:1", ":equals:DE", "entite:equals:DE\npays"]) {
    await field.fill("");
    await field.click();
    await page.keyboard.type(typed);
    await expect(field, typed).toHaveAttribute("aria-invalid", "true");
    await expect(field, typed).toHaveAccessibleDescription(/invalide/i);
    await expect(applyEntity(page), typed).toBeDisabled();
    await expect(save(page), typed).toBeDisabled();
  }
  expect(await seriousViolations(page)).toEqual([]);
  // « Annuler » ferme le formulaire sans rien retenir.
  await entities(page).getByRole("button", { name: "Annuler", exact: true }).click();
  await expect(field).toHaveCount(0);
  await expect(save(page)).toBeDisabled();
  // Même refus dans le formulaire « + Entité ».
  await addEntity(page).click();
  await entityField(page).click();
  await page.keyboard.type(NEW);
  await typeInto(page, perimeterField(page), "entite=IT");
  await expect(perimeterField(page)).toHaveAttribute("aria-invalid", "true");
  await expect(entities(page).getByRole("button", { name: "Ajouter", exact: true })).toBeDisabled();

  // Par l'API : 422, rien n'est écrit, ni sur le distant ni dans les branches du clone.
  const remoteRefs = refs(ws.remote);
  const localRefs = refs(localRepo(ws), "refs/heads");
  const count = async () => ((await (await request.get(`${ws.api}/proposals?status=all`)).json()) as unknown[]).length;
  const proposalsBefore = await count();
  const admin = await (await request.get(`${ws.api}/admin`)).json();
  const invalid: unknown[][] = [
    [{ id: "nordis-de", perimeter: ["entite=DE"] }],
    [{ id: "nordis-de", label: NAME, perimeter: ["entite:equal:DE"] }],
    [{ id: "nordis-de", perimeter: ["entite:equals:"] }],
    [{ id: "nordis-de", label: NAME, pays: "DE" }],
    [{ id: "nordis-xx", label: NAME }],
    [{ id: "Nordis-DE", label: NAME }],
    [{ id: "nordis-de", label: NAME }, { id: "nordis-de", perimeter: [PERIMETER] }],
  ];
  for (const changed of invalid) {
    const response = await request.post(`${ws.api}/admin/governance`, { data: { governance: admin.governance, base_digest: admin.base_digest, entities_changed: changed } });
    expect(response.status(), JSON.stringify(changed)).toBe(422);
  }
  expect(refs(ws.remote)).toBe(remoteRefs);
  expect(refs(localRepo(ws), "refs/heads")).toBe(localRefs);
  expect(await count()).toBe(proposalsBefore);
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(before);
  // Témoin : la même requête, bien formée, est acceptée.
  const accepted = await request.post(`${ws.api}/admin/governance`, { data: { governance: admin.governance, base_digest: admin.base_digest, entities_changed: [{ id: "nordis-de", perimeter: [PERIMETER] }] } });
  expect(accepted.status(), await accepted.text()).toBe(201);
  expect(changedLines(before, blob(ws.remote, "main", "atlas.yaml"))).toHaveLength(1);
});
