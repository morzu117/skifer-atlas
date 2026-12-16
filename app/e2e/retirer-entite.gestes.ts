import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { isolatedDemo, python } from "./isolation";
import { blob, entities, entityItem, JULIEN, localRepo, NEW, openAdmin, refs, save, saveAndWait, useEntityIds } from "./entites.gestes";

// Plan 0045 (ADR 0093) : retirer depuis l'Administration une entité inutilisée, et dire ce
// qui retient une entité encore utilisée. Gestes partagés par retirer-entite.spec.ts
// (Chromium) et retirer-entite.webkit.spec.ts (WebKit, le moteur de la vue Tauri sous macOS).
// julien.h, seul référent de l'espace de démonstration, sur son propre serveur (8795) :
// chaque scénario a sa copie isolée de Groupe Nordis, préparée avant publication.
// Oracle : plan 0045 (critères 1 à 5), ADR 0093, 0089, 0092 et 0021, guide de style 10.7.

export type Ws = Awaited<ReturnType<typeof isolatedDemo>>;
export type Reference = { kind: "variant" | "member" | "access_point" | "proposal"; id: string | number | null; label: string };

/** « Retirer l'entité <id> » (plan 0045, « App »). */
export const removeEntity = (page: Page, id: string) => entities(page).getByRole("button", { name: `Retirer l'entité ${id}`, exact: true });
/** Le badge « Retirée » et l'action « Annuler » de l'entité marquée. */
export const removedBadge = (page: Page, id: string) => entityItem(page, id).getByText("Retirée", { exact: true });
export const cancelRemoval = (page: Page, id: string) => entityItem(page, id).getByRole("button", { name: "Annuler", exact: true });
/** La ligne justificative rédigée par l'Administration (plan 0045, « Serveur »). */
export const removedLine = (id: string) => `Entité « ${id} » retirée.`;

/** Vrai si l'identifiant de l'entité (ou un de ses ancêtres dans la ligne) est barré. */
export async function struck(page: Page, id: string): Promise<boolean> {
  return entityItem(page, id).locator("code").evaluate((code) => {
    for (let node: Element | null = code; node && node.tagName !== "LI"; node = node.parentElement) {
      if (getComputedStyle(node).textDecorationLine.includes("line-through")) return true;
    }
    return false;
  });
}

/** Retouche d'un fichier texte du clone, à l'octet près (pas de réécriture YAML). */
export function patch(work: string, path: string, change: (text: string) => string) {
  const file = join(work, path);
  const before = readFileSync(file, "utf8");
  const after = change(before);
  expect(after, `${path} retouché`).not.toBe(before);
  writeFileSync(file, after, "utf8");
}

/** Ajout d'un membre à `governance.yaml` (réécrit par un vrai sérialiseur YAML). */
export function addMember(work: string, member: { account: string; name: string; entity: string }) {
  python(`import sys,json,yaml
from pathlib import Path
p=Path(sys.argv[1])/'governance.yaml'
d=yaml.safe_load(p.read_text(encoding='utf-8'))
m=json.loads(sys.argv[2])
m['roles']=[{'role':'contributeur'}]
d['members'].append(m)
p.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')`, work, JSON.stringify(member));
}

/** Copie de dbx-fr sous l'identifiant `id`, pour l'entité `entity`, dans `access_points.yaml`. */
export function addAccessPoint(work: string, id: string, entity: string) {
  python(`import sys,yaml
from pathlib import Path
p=Path(sys.argv[1])/'access_points.yaml'
d=yaml.safe_load(p.read_text(encoding='utf-8'))
a=dict(next(a for a in d['access_points'] if a['id']=='dbx-fr'))
a['id']=sys.argv[2]
a['entity']=sys.argv[3]
d['access_points'].append(a)
p.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')`, work, id, entity);
}

/** La déclinaison française de Revenu net, adaptée à l'entité `entity` (identifiant et entité). */
export function variantFor(work: string, entity: string) {
  const french = readFileSync(join(work, "variants", "revenu-net", "nordis-fr.yaml"), "utf8");
  const text = french.replace(/^ {2}id: revenu-net--nordis-fr$/m, `  id: revenu-net--${entity}`).replace(/^entity: nordis-fr$/m, `entity: ${entity}`);
  expect(text).toContain(`id: revenu-net--${entity}`);
  expect(text).toContain(`entity: ${entity}`);
  return text;
}

/** `atlas.yaml` du clone, avant publication, avec nordis-it en fin de liste en bloc. */
export const appendNew = (text: string) => text.replace("- nordis-es\n", `- nordis-es\n- ${NEW}\n`);

/** Copie isolée sur le serveur de julien.h, `atlas.yaml` retouché par `meta` (texte brut) et
 * le clone par `edit`. Rend aussi `atlas.yaml` tel qu'il était avant `meta` : c'est le
 * fichier attendu à l'octet près une fois l'entité retirée. */
export async function prepared(request: APIRequestContext, meta: (text: string) => string, options: { base?: (text: string) => string; edit?: (work: string) => void } = {}) {
  let original = "";
  const ws = await isolatedDemo(request, JULIEN, (work) => {
    useEntityIds(work);
    // `base` donne la forme du fichier (liste compacte, CRLF…) avant l'entité à retirer.
    if (options.base) patch(work, "atlas.yaml", options.base);
    original = readFileSync(join(work, "atlas.yaml"), "utf8");
    patch(work, "atlas.yaml", meta);
    options.edit?.(work);
  });
  return { ws, original };
}

/** Ce qui ne doit pas bouger quand le serveur refuse : refs du distant et branches du clone,
 * nombre de propositions, `atlas.yaml` sur `main`. */
export async function untouched(request: APIRequestContext, ws: Ws) {
  const count = async () => ((await (await request.get(`${ws.api}/proposals?status=all`)).json()) as unknown[]).length;
  const state = { remote: refs(ws.remote), local: refs(localRepo(ws), "refs/heads"), proposals: await count(), meta: blob(ws.remote, "main", "atlas.yaml") };
  return async () => {
    expect(refs(ws.remote), "refs du distant").toBe(state.remote);
    expect(refs(localRepo(ws), "refs/heads"), "branches du clone").toBe(state.local);
    expect(await count(), "propositions").toBe(state.proposals);
    expect(blob(ws.remote, "main", "atlas.yaml"), "atlas.yaml sur main").toBe(state.meta);
  };
}

/** L'enregistrement de l'Administration par l'API, avec `entities_removed`. */
export async function removeByApi(request: APIRequestContext, ws: Ws, removed: string[]) {
  const admin = await (await request.get(`${ws.api}/admin`)).json();
  return request.post(`${ws.api}/admin/governance`, { data: { governance: admin.governance, base_digest: admin.base_digest, entities_removed: removed } });
}

/** Critères 2 et 3 : le bouton est inactif, la description dit exactement `description`, et
 * l'API refuse en 409 `entity_in_use` avec `references`, sans rien écrire. */
export async function blocked(page: Page, request: APIRequestContext, ws: Ws, entity: string, description: string, references: Reference[]) {
  await openAdmin(page, ws);
  const button = removeEntity(page, entity);
  await expect(button).toBeVisible();
  await expect(button).toBeDisabled();
  await expect(button).toHaveAccessibleDescription(description);
  await expect(entityItem(page, entity)).toContainText(description);
  await expect(removedBadge(page, entity)).toHaveCount(0);
  await expect(save(page)).toBeDisabled();
  // Inactif : un clic forcé ne marque rien.
  await button.click({ force: true });
  await expect(removedBadge(page, entity)).toHaveCount(0);
  await expect(save(page)).toBeDisabled();

  const check = await untouched(request, ws);
  const response = await removeByApi(request, ws, [entity]);
  expect(response.status(), await response.text()).toBe(409);
  const body = await response.json();
  expect(body.detail.code).toBe("entity_in_use");
  expect(body.detail.details).toEqual(references);
  await check();
}

/** Marque `entity` retirée au clavier : focus sur « Retirer l'entité <id> », puis Entrée. */
export async function pressRemove(page: Page, entity: string) {
  const button = removeEntity(page, entity);
  await button.focus();
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
}

/** « Annuler » au clavier, sur l'entité marquée « Retirée ». */
export async function pressCancel(page: Page, entity: string) {
  const cancel = cancelRemoval(page, entity);
  await cancel.focus();
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Enter");
}

/** L'entité est marquée retirée : barrée, badge « Retirée », « Annuler », plus de « Retirer ». */
export async function expectMarked(page: Page, entity: string) {
  await expect(removedBadge(page, entity)).toBeVisible();
  await expect(cancelRemoval(page, entity)).toBeVisible();
  await expect(removeEntity(page, entity)).toHaveCount(0);
  expect(await struck(page, entity)).toBe(true);
}

/** L'entité est rétablie : ni barrée ni badge, « Retirer » actif sans description. */
export async function expectRestored(page: Page, entity: string) {
  await expect(removedBadge(page, entity)).toHaveCount(0);
  await expect(cancelRemoval(page, entity)).toHaveCount(0);
  await expect(removeEntity(page, entity)).toBeEnabled();
  await expect(removeEntity(page, entity)).toHaveAccessibleDescription("");
  expect(await struck(page, entity)).toBe(false);
}

/** Enregistre (référent seul : « Enregistrer et fusionner ») et vérifie le message de fusion. */
export async function saveMerged(page: Page) {
  await expect(save(page)).toBeEnabled();
  await expect(save(page)).toHaveText("Enregistrer et fusionner");
  const saved = await saveAndWait(page);
  expect(saved.merged).toBe(true);
  await expect(page.getByText(`Paramètres enregistrés : proposition n° ${saved.id} fusionnée sans revue.`)).toBeVisible();
  return saved;
}

/** WebKit et Chromium (critères 1 et « Annuler ») : nordis-it, préparée inutilisée en fin de
 * liste en bloc, est marquée « Retirée » au clavier, rétablie par « Annuler » au clavier, puis
 * de nouveau marquée et fusionnée. `atlas.yaml` sur `main` redevient celui d'avant la
 * préparation, à l'octet près ; la justification dit « Entité « nordis-it » retirée. ». */
export async function removeAndCancelByKeyboard(page: Page, request: APIRequestContext) {
  const { ws, original } = await prepared(request, appendNew);
  await openAdmin(page, ws);
  await expect(save(page)).toBeDisabled();
  await expectRestored(page, NEW);

  await pressRemove(page, NEW);
  await expectMarked(page, NEW);
  await expect(save(page)).toBeEnabled();
  await pressCancel(page, NEW);
  await expectRestored(page, NEW);
  await expect(save(page)).toBeDisabled();

  await pressRemove(page, NEW);
  await expectMarked(page, NEW);
  const saved = await saveMerged(page);
  await expect(entityItem(page, NEW)).toHaveCount(0);
  await expect(save(page)).toBeDisabled();
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(original);
  const detail = await (await request.get(`${ws.api}/proposals/${saved.id}`)).json();
  expect(detail.justification).toContain(removedLine(NEW));
  return { ws, saved };
}

/** WebKit et Chromium (critère 4) : nordis-it n'est retenue que par Lucia B. « Modifier
 * Lucia B. », l'entité changée au clavier en nordis-fr (frappe dans la liste), « Appliquer » au
 * clavier : « Retirer » se réactive aussitôt ; le retrait et le changement de membre partent
 * dans le même enregistrement, fusionné. */
export async function moveLastMemberThenRemove(page: Page, request: APIRequestContext) {
  const { ws, original } = await prepared(request, appendNew, { edit: (work) => addMember(work, { account: "lucia.b", name: "Lucia B.", entity: NEW }) });
  await openAdmin(page, ws);
  await expect(removeEntity(page, NEW)).toBeDisabled();
  await expect(removeEntity(page, NEW)).toHaveAccessibleDescription("Utilisée par : membre Lucia B.");

  const edit = page.getByRole("button", { name: "Modifier Lucia B.", exact: true });
  await edit.focus();
  await page.keyboard.press("Enter");
  const form = page.getByRole("group", { name: "Membre Lucia B." });
  const entity = form.getByRole("combobox", { name: "Entité" });
  await expect(entity).toHaveValue(NEW);
  await entity.focus();
  await expect(entity).toBeFocused();
  await page.keyboard.type("nordis-f");
  await expect(entity).toHaveValue("nordis-fr");
  const apply = form.getByRole("button", { name: "Appliquer", exact: true });
  await apply.focus();
  await page.keyboard.press("Enter");
  await expect(form).toHaveCount(0);

  // Plus aucun membre sur nordis-it : le bouton se réactive aussitôt, sans description.
  await expectRestored(page, NEW);
  await pressRemove(page, NEW);
  await expectMarked(page, NEW);
  const saved = await saveMerged(page);
  expect(blob(ws.remote, "main", "atlas.yaml")).toBe(original);
  const governance = JSON.parse(python("import sys,json,yaml; print(json.dumps(yaml.safe_load(sys.argv[1])))", blob(ws.remote, "main", "governance.yaml"))) as { members: { account: string; entity: string }[] };
  expect(governance.members.find((m) => m.account === "lucia.b")).toMatchObject({ entity: "nordis-fr" });
  expect(governance.members.filter((m) => m.entity === NEW)).toEqual([]);
  const detail = await (await request.get(`${ws.api}/proposals/${saved.id}`)).json();
  expect(detail.justification).toContain(removedLine(NEW));
  await expect(entityItem(page, NEW)).toHaveCount(0);
}

/** Les références lues par l'API de l'Administration pour `entity`. */
export async function inUse(request: APIRequestContext, ws: Ws, entity: string): Promise<Reference[]> {
  const admin = await (await request.get(`${ws.api}/admin`)).json();
  return admin.in_use?.[entity] ?? [];
}
