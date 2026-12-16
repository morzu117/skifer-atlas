import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { API, seriousViolations } from "./demo";
import { git, isolatedDemo, python, test } from "./isolation";
import {
  blob,
  confirmEntity,
  entities,
  entityItem,
  JULIEN,
  NEW,
  nordis,
  openAdmin,
  save,
  typeEntity,
  useEntityIds,
} from "./entites.gestes";
import { labelField, parsedEntities, perimeterField, typeInto } from "./entites-perimetre.gestes";
import {
  addAccessPoint,
  addMember,
  appendNew,
  blocked,
  cancelRemoval,
  expectMarked,
  expectRestored,
  inUse,
  moveLastMemberThenRemove,
  patch,
  prepared,
  removeAndCancelByKeyboard,
  removeByApi,
  removedBadge,
  removedLine,
  removeEntity,
  saveMerged,
  untouched,
  variantFor,
} from "./retirer-entite.gestes";

// Plan 0045 de bout en bout (ADR 0093) : retirer une entité inutilisée depuis l'Administration,
// par la proposition de gouvernance, et dire ce qui retient une entité encore utilisée. Chaque
// test a sa copie isolée de Groupe Nordis, sur le serveur de julien.h (8795), seul référent ;
// l'historique des comparaisons (critère 5) est celui du serveur principal (8799, anna.k), où
// la comparaison s'exécute en local (ATLAS_COMPARE_DATA). Les effets se lisent sur `main` du
// dépôt distant. Oracle : docs/plans/0045-retirer-une-entite.md, critères 1 à 5.

// Adhésion à la copie isolée (clone et index) puis fusion : plus de 30 s sur un poste chargé.
test.describe.configure({ timeout: 60_000 });

/** nordis-it sous forme objet, en mapping YAML en bloc (écrit à la main). */
const ITALY = "- id: nordis-it\n  label: Nordis Italie\n  perimeter:\n  - entite:equals:IT\n";
/** nordis-it sous forme objet, telle que l'Administration l'écrit (plan 0044 : objet compact). */
const ITALY_FLOW = "- {id: nordis-it, label: Nordis Italie, perimeter: ['entite:equals:IT']}\n";

test("[S-0045-01] « + Entité » nordis-it fusionnée, puis « Retirer » et « Enregistrer et fusionner » : atlas.yaml redevient celui d'avant l'ajout, à l'octet près", async ({ page, request }) => {
  const ws = await nordis(request);
  const original = blob(ws.remote, "main", "atlas.yaml");
  await openAdmin(page, ws);
  await typeEntity(page, NEW);
  await confirmEntity(page).click();
  expect((await saveMerged(page)).id).toBeGreaterThan(0);
  expect(parsedEntities(blob(ws.remote, "main", "atlas.yaml"))).toEqual(["nordis-fr", "nordis-de", "nordis-es", NEW]);

  // Relue sur main, inutilisée : « Retirer » est actif, sans description.
  await expectRestored(page, NEW);
  expect(await inUse(request, ws, NEW)).toEqual([]);
  const commit = git(ws.remote, "rev-parse", "main");
  await removeEntity(page, NEW).click();
  await expectMarked(page, NEW);
  expect(await seriousViolations(page)).toEqual([]);
  const saved = await saveMerged(page);

  // L'entité a disparu de l'écran, et rien ne reste à enregistrer.
  await expect(entityItem(page, NEW)).toHaveCount(0);
  await expect(save(page)).toBeDisabled();
  const after = blob(ws.remote, "main", "atlas.yaml");
  expect(after).toBe(original);
  expect(git(ws.remote, "diff", "--name-only", commit, "main").split("\n")).toContain("atlas.yaml");
  const detail = await (await request.get(`${ws.api}/proposals/${saved.id}`)).json();
  expect(detail.justification).toContain("Paramètres modifiés depuis l'administration de l'espace :");
  expect(detail.justification).toContain(removedLine(NEW));
  expect((await (await request.get(`${ws.api}/admin`)).json()).entities).toEqual(["nordis-fr", "nordis-de", "nordis-es"]);
  await page.reload();
  await expect(entities(page)).toBeVisible();
  await expect(entityItem(page, "nordis-fr")).toBeVisible();
  await expect(entityItem(page, NEW)).toHaveCount(0);
});

test("[S-0045-01] « + Entité » nordis-it avec nom et périmètre (forme objet) fusionnée, puis retirée : atlas.yaml redevient celui d'avant l'ajout, à l'octet près", async ({ page, request }) => {
  const ws = await nordis(request);
  const original = blob(ws.remote, "main", "atlas.yaml");
  await openAdmin(page, ws);
  await typeEntity(page, NEW);
  await typeInto(page, labelField(page), "Nordis Italie");
  await typeInto(page, perimeterField(page), "entite:equals:IT");
  await confirmEntity(page).click();
  await saveMerged(page);
  expect(parsedEntities(blob(ws.remote, "main", "atlas.yaml"))).toEqual(["nordis-fr", "nordis-de", "nordis-es", { id: NEW, label: "Nordis Italie", perimeter: ["entite:equals:IT"] }]);

  await expect(entityItem(page, NEW)).toContainText("Nordis Italie");
  await expectRestored(page, NEW);
  await removeEntity(page, NEW).click();
  await expectMarked(page, NEW);
  const saved = await saveMerged(page);
  await expect(entityItem(page, NEW)).toHaveCount(0);
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(original);
  const detail = await (await request.get(`${ws.api}/proposals/${saved.id}`)).json();
  expect(detail.justification).toContain(removedLine(NEW));
});

test("[S-0045-01] forme objet en mapping YAML en bloc (nom et périmètre), entre deux entrées dont une autre forme objet en bloc : retirée, le reste à l'octet près", async ({ page, request }) => {
  const { ws, original } = await prepared(request, (text) => text.replace("- nordis-fr\n", `- nordis-fr\n${ITALY}`), {
    base: (text) => text.replace("- nordis-de\n", "- id: nordis-de\n  label: Nordis Allemagne\n"),
  });
  expect(parsedEntities(blob(ws.remote, "main", "atlas.yaml"))).toEqual([
    "nordis-fr", { id: NEW, label: "Nordis Italie", perimeter: ["entite:equals:IT"] }, { id: "nordis-de", label: "Nordis Allemagne" }, "nordis-es",
  ]);
  await openAdmin(page, ws);
  await expect(entityItem(page, NEW)).toContainText("Nordis Italie");
  await expectRestored(page, NEW);
  await removeEntity(page, NEW).click();
  await expectMarked(page, NEW);
  await saveMerged(page);
  await expect(entityItem(page, NEW)).toHaveCount(0);
  await expect(entityItem(page, "nordis-de")).toContainText("Nordis Allemagne");
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(original);
});

test("[S-0045-01] liste compacte (celle de l'exemple) : nordis-it retirée au milieu puis en fin de liste, le reste à l'octet près", async ({ page, request }) => {
  const compact = (text: string) => text.replace("entities:\n- nordis-fr\n- nordis-de\n- nordis-es\n", "entities: [nordis-fr, nordis-de, nordis-es]\n");
  for (const meta of [
    (text: string) => text.replace("[nordis-fr, nordis-de", `[nordis-fr, ${NEW}, nordis-de`),
    (text: string) => text.replace("nordis-es]", `nordis-es, ${NEW}]`),
  ]) {
    const { ws, original } = await prepared(request, meta, { base: compact });
    expect(original).toContain("entities: [nordis-fr, nordis-de, nordis-es]\n");
    expect(parsedEntities(blob(ws.remote, "main", "atlas.yaml"))).toContain(NEW);
    await openAdmin(page, ws);
    await removeEntity(page, NEW).click();
    await expectMarked(page, NEW);
    await saveMerged(page);
    expect(blob(ws.remote, "main", "atlas.yaml")).toBe(original);
  }
});

test("[S-0045-01] fins de ligne CRLF, forme objet compacte en fin de liste : retirée, le reste à l'octet près", async ({ page, request }) => {
  const { ws, original } = await prepared(request, (text) => text.replace("- nordis-es\r\n", `- nordis-es\r\n${ITALY_FLOW.replace("\n", "\r\n")}`), {
    base: (text) => text.replaceAll("\n", "\r\n"),
  });
  expect(original).toContain("- nordis-es\r\n");
  expect(blob(ws.remote, "main", "atlas.yaml")).toContain("- {id: nordis-it, label: Nordis Italie, perimeter: ['entite:equals:IT']}\r\n");
  await openAdmin(page, ws);
  await removeEntity(page, NEW).click();
  await expectMarked(page, NEW);
  await saveMerged(page);
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(original);
});

test("[S-0045-02] nordis-fr, qui a sa déclinaison de Revenu net : « Retirer » inactif, « Utilisée par : » cite la déclinaison ; l'API répond 409 entity_in_use sans créer de branche", async ({ page, request }) => {
  const ws = await nordis(request);
  await openAdmin(page, ws);
  const button = removeEntity(page, "nordis-fr");
  await expect(button).toBeDisabled();
  await expect(button).toHaveAccessibleDescription(/^Utilisée par : /);
  await expect(button).toHaveAccessibleDescription(/déclinaison Revenu net/);
  await expect(entityItem(page, "nordis-fr")).toContainText("Utilisée par : ");
  await expect(entityItem(page, "nordis-fr")).toContainText("déclinaison Revenu net");
  // Les trois entités de la démo ont chacune leur déclinaison.
  for (const entity of ["nordis-de", "nordis-es"]) {
    await expect(removeEntity(page, entity)).toBeDisabled();
    await expect(removeEntity(page, entity)).toHaveAccessibleDescription(/déclinaison Revenu net/);
  }
  expect(await seriousViolations(page)).toEqual([]);

  const check = await untouched(request, ws);
  const response = await removeByApi(request, ws, ["nordis-fr"]);
  expect(response.status(), await response.text()).toBe(409);
  const body = await response.json();
  expect(body.detail.code).toBe("entity_in_use");
  expect(body.detail.details).toEqual(expect.arrayContaining([{ kind: "variant", id: "revenu-net--nordis-fr", label: "Revenu net" }]));
  await check();
});

test("[S-0045-02] nordis-it retenue par sa seule déclinaison : « Utilisée par : déclinaison Revenu net », 409 entity_in_use avec cette référence, rien d'écrit", async ({ page, request }) => {
  const { ws } = await prepared(request, appendNew, { edit: (work) => writeFileSync(join(work, "variants", "revenu-net", `${NEW}.yaml`), variantFor(work, NEW), "utf8") });
  await blocked(page, request, ws, NEW, "Utilisée par : déclinaison Revenu net", [{ kind: "variant", id: `revenu-net--${NEW}`, label: "Revenu net" }]);
});

test("[S-0045-03] nordis-it retenue par un seul membre : « Utilisée par : membre Lucia B. », 409 entity_in_use, rien d'écrit", async ({ page, request }) => {
  const { ws } = await prepared(request, appendNew, { edit: (work) => addMember(work, { account: "lucia.b", name: "Lucia B.", entity: NEW }) });
  await blocked(page, request, ws, NEW, "Utilisée par : membre Lucia B.", [{ kind: "member", id: "lucia.b", label: "Lucia B." }]);
});

test("[S-0045-03] nordis-it retenue par un seul point d'accès : « Utilisée par : point d'accès dbx-it », 409 entity_in_use, rien d'écrit", async ({ page, request }) => {
  const { ws } = await prepared(request, appendNew, { edit: (work) => addAccessPoint(work, "dbx-it", NEW) });
  await blocked(page, request, ws, NEW, "Utilisée par : point d'accès dbx-it", [{ kind: "access_point", id: "dbx-it", label: "dbx-it" }]);
});

test("[S-0045-03] nordis-it retenue par une seule proposition ouverte (sa déclinaison de Revenu net) : « Utilisée par : proposition n° N », 409 entity_in_use, rien d'écrit", async ({ page, request }) => {
  const { ws } = await prepared(request, appendNew);
  const created = await request.post(`${ws.api}/proposals`, { data: { document_yaml: variantFor(ws.work, NEW), justification: "Règle italienne différente.", base_version: null } });
  expect(created.status(), await created.text()).toBe(201);
  const proposal = await created.json();
  // La déclinaison n'est pas sur main : seule la proposition ouverte retient l'entité.
  expect(git(ws.remote, "ls-tree", "--name-only", "main", "variants/revenu-net/").split("\n")).not.toContain(`variants/revenu-net/${NEW}.yaml`);
  await blocked(page, request, ws, NEW, `Utilisée par : proposition n° ${proposal.id}`, [{ kind: "proposal", id: proposal.id, label: proposal.title }]);
});

test("[S-0045-04] Chromium : le dernier membre de nordis-it passe au clavier sur nordis-fr ; « Retirer » se réactive aussitôt, et le retrait aboutit dans le même enregistrement", async ({ page, request }) => {
  await moveLastMemberThenRemove(page, request);
});

test("[S-0045-04] par l'API : le même changement de membre et le retrait dans un seul enregistrement sont acceptés ; le retrait seul est refusé", async ({ request }) => {
  const { ws, original } = await prepared(request, appendNew, { edit: (work) => addMember(work, { account: "lucia.b", name: "Lucia B.", entity: NEW }) });
  const check = await untouched(request, ws);
  const refused = await removeByApi(request, ws, [NEW]);
  expect(refused.status(), await refused.text()).toBe(409);
  expect((await refused.json()).detail).toMatchObject({ code: "entity_in_use", details: [{ kind: "member", id: "lucia.b", label: "Lucia B." }] });
  await check();

  const admin = await (await request.get(`${ws.api}/admin`)).json();
  const governance = { ...admin.governance, members: admin.governance.members.map((m: { account: string }) => (m.account === "lucia.b" ? { ...m, entity: "nordis-fr" } : m)) };
  const accepted = await request.post(`${ws.api}/admin/governance`, { data: { governance, base_digest: admin.base_digest, entities_removed: [NEW] } });
  expect(accepted.status(), await accepted.text()).toBe(201);
  expect((await accepted.json()).merged).toBe(true);
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(original);
});

test("[S-0045-01] « Annuler » sur nordis-it marquée « Retirée » la rétablit ; l'enregistrement d'un autre changement ne la retire pas", async ({ page, request }) => {
  const { ws } = await prepared(request, appendNew);
  const before = blob(ws.remote, "main", "atlas.yaml");
  await openAdmin(page, ws);
  await removeEntity(page, NEW).click();
  await expectMarked(page, NEW);
  await expect(save(page)).toBeEnabled();
  await cancelRemoval(page, NEW).click();
  await expectRestored(page, NEW);
  // Rien d'autre n'a changé : il n'y a plus rien à enregistrer.
  await expect(save(page)).toBeDisabled();

  // Un autre changement, puis l'enregistrement : nordis-it reste.
  await page.getByRole("button", { name: "Domaine", exact: true }).click();
  const form = page.getByRole("group", { name: "Nouveau domaine" });
  await form.getByRole("textbox", { name: /Libellé/ }).fill("Achats");
  await form.getByRole("button", { name: "Ajouter le domaine" }).click();
  const saved = await saveMerged(page);
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(before);
  expect(parsedEntities(blob(ws.remote, "main", "atlas.yaml"))).toContain(NEW);
  const detail = await (await request.get(`${ws.api}/proposals/${saved.id}`)).json();
  expect(detail.justification).not.toContain("retirée");
  await expect(entityItem(page, NEW)).toBeVisible();
  await expect(removedBadge(page, NEW)).toHaveCount(0);
  await expect(removeEntity(page, NEW)).toBeEnabled();
});

test("[S-0045-01] Chromium : « Retirer » et « Annuler » au clavier, puis retrait fusionné ; atlas.yaml à l'octet près", async ({ page, request }) => {
  await removeAndCancelByKeyboard(page, request);
});

test("[S-0045-05] l'historique local des comparaisons de nordis-es, retirée sur main, reste consultable dans l'écran Comparaison, sous son identifiant", async ({ page, request }) => {
  test.setTimeout(150_000);
  // Copie isolée sur le serveur principal (anna.k, comparaison locale) ; nordis-es y porte un nom
  // lisible, sous la forme objet compacte qu'écrit l'Administration (plan 0044).
  const ws = await isolatedDemo(request, API, (work) => {
    useEntityIds(work);
    patch(work, "atlas.yaml", (text) => text.replace("- nordis-es\n", "- {id: nordis-es, label: Nordis Espagne}\n"));
  });
  await page.goto(`${ws.root}/comparaison`);
  await expect(page.getByRole("heading", { level: 1, name: "Comparaison" })).toBeVisible();
  await page.getByRole("button", { name: /Lancer la comparaison|Relancer/ }).click();
  await expect(page.getByRole("button", { name: "Relancer" })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/id=\d+/);
  const id = Number(new URL(page.url().replace("/#/", "/")).searchParams.get("id"));
  await expect.poll(async () => (await (await request.get(`${ws.api}/comparisons/${id}`)).json()).status, { timeout: 60_000 }).toBe("done");

  // Ce qui retient nordis-es, retiré par les gestes de chaque objet : ici, préparé sur le
  // distant (déclinaison, membre Sofia R., point snow-es), puis ses propositions ouvertes
  // retirées par le référent.
  python(`import sys,yaml
from pathlib import Path
w=Path(sys.argv[1])
(w/'variants'/'revenu-net'/'nordis-es.yaml').unlink()
g=w/'governance.yaml'; d=yaml.safe_load(g.read_text(encoding='utf-8'))
d['members']=[m for m in d['members'] if m.get('entity')!='nordis-es']
g.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')
a=w/'access_points.yaml'; d=yaml.safe_load(a.read_text(encoding='utf-8'))
d['access_points']=[p for p in d['access_points'] if p.get('entity')!='nordis-es']
a.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')`, ws.work);
  git(ws.work, "add", "-A");
  git(ws.work, "commit", "-qm", "nordis-es n'est plus utilisée");
  git(ws.work, "push", "-q", "origin", "main");
  const joined = await request.post(`${JULIEN}/api/workspaces/join`, { data: { remote_url: ws.remote } });
  expect(joined.status(), await joined.text()).toBe(201);
  const julien = { ...ws, api: `${JULIEN}/api/workspaces/${ws.id}` };
  const open = (await (await request.get(`${julien.api}/proposals?status=open&entity=nordis-es`)).json()) as { id: number }[];
  for (const proposal of open) {
    const closed = await request.post(`${julien.api}/proposals/${proposal.id}/close`, { data: { reason: "Entité abandonnée." } });
    expect(closed.ok(), await closed.text()).toBe(true);
  }

  // julien.h retire nordis-es depuis l'Administration (l'app rechargée, sur son serveur).
  await page.goto("about:blank");
  await openAdmin(page, julien);
  await expectRestored(page, "nordis-es");
  await removeEntity(page, "nordis-es").click();
  await expectMarked(page, "nordis-es");
  await saveMerged(page);
  expect(parsedEntities(blob(ws.remote, "main", "atlas.yaml"))).toEqual(["nordis-fr", "nordis-de"]);

  // anna.k, sur son poste : l'espace synchronisé ne connaît plus nordis-es…
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const synced = await request.post(`${ws.api}/sync`, { data: {} });
  expect(synced.ok(), await synced.text()).toBe(true);
  expect(((await (await request.get(ws.api)).json()) as { entities: string[] }).entities).toEqual(["nordis-fr", "nordis-de"]);
  // … mais son historique local est intact.
  const run = (await (await request.get(`${ws.api}/comparisons/${id}`)).json()) as { results: { entity: string; cells: unknown[] }[] };
  expect(run.results.find((r) => r.entity === "nordis-es")?.cells).toHaveLength(8);

  // À l'écran : l'historique cite nordis-es, et son détail s'ouvre, sous son identifiant.
  await page.goto(`${ws.root}/comparaison?vue=historique`);
  await expect(page.getByRole("heading", { level: 1, name: "Historique des comparaisons" })).toBeVisible();
  const rows = page.getByRole("table").getByRole("row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(1)).toContainText("nordis-es 75 %");
  await page.goto(`${ws.root}/comparaison`);
  const strip = page.getByRole("region", { name: "Dernières comparaisons" });
  await strip.getByRole("link", { name: new RegExp(`n° ${id} · Revenu net`) }).click();
  // La matrice ne croise que les déclinaisons actuelles ; le détail de la comparaison n° id
  // garde nordis-es parmi ses déclinaisons, sous son identifiant.
  const matrix = page.getByRole("group", { name: "Matrice des comparaisons" });
  await expect(matrix.getByRole("columnheader", { name: "nordis-de" })).toBeVisible();
  await expect(matrix.getByRole("columnheader", { name: /nordis-es|Nordis Espagne/ })).toHaveCount(0);
  const chosen = page.getByRole("region", { name: /^Détail · Revenu net · / });
  await expect(chosen.getByText(new RegExp(`^Comparaison n° ${id} · `))).toBeVisible();
  const variant = chosen.getByRole("combobox", { name: "Déclinaison" });
  await expect(variant.locator("option")).toHaveText(["nordis-de", "nordis-es", "nordis-fr"]);
  await variant.selectOption("nordis-es");
  const detail = page.getByRole("region", { name: /^Détail · Revenu net · nordis-es · / });
  await expect(detail.getByText(new RegExp(`^Comparaison n° ${id} · `))).toBeVisible();
  await expect(detail.getByRole("columnheader", { name: "Déclinaison nordis-es" })).toBeVisible();
  await expect(detail.getByRole("row").filter({ has: page.locator("td") })).toHaveCount(8);
  await expect(detail.locator("tr.is-out")).toHaveCount(2);
  await expect(page.getByRole("main")).not.toContainText("Nordis Espagne");
  expect(await seriousViolations(page)).toEqual([]);
});
