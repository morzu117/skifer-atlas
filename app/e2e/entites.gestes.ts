import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { git, isolatedDemo, python, relay } from "./isolation";

// Plan 0041 (ADR 0089) : ajouter une entité depuis l'Administration. Gestes partagés par
// entites.spec.ts (Chromium) et entites.webkit.spec.ts (WebKit, le moteur de la vue Tauri
// sous macOS). julien.h, seul référent de l'espace de démonstration, sur son propre serveur
// (8795) : chaque scénario a sa copie isolée de Groupe Nordis, rattachée à son dépôt nu local.
// Oracle : plan 0041 (critères 1 à 6), ADR 0089, guide de style 10.7 et maquette 10.7.

export const JULIEN = "http://127.0.0.1:8795";
export const HINT = "Minuscules, chiffres et tirets, ex. nordis-de.";
/** Entité libre dans l'espace de démonstration (nordis-fr, nordis-de et nordis-es existent). */
export const NEW = "nordis-it";
const DATA = process.env.ATLAS_E2E_DATA!;

type Ws = Awaited<ReturnType<typeof isolatedDemo>>;

export const entities = (page: Page) => page.getByRole("region", { name: "Entités" });
export const addEntity = (page: Page) => entities(page).getByRole("button", { name: "+ Entité", exact: true });
export const entityField = (page: Page) => page.getByLabel("Identifiant de l'entité");
export const confirmEntity = (page: Page) => entities(page).getByRole("button", { name: "Ajouter", exact: true });
export const entityItem = (page: Page, id: string) => entities(page).getByRole("listitem").filter({ has: page.locator("code", { hasText: new RegExp(`^${id}$`) }) });
/** « Enregistrer et fusionner » (référent seul) ou « Enregistrer et créer la proposition » (ADR 0021). */
export const save = (page: Page) => page.getByRole("button", { name: /^Enregistrer et (fusionner|créer la proposition)$/ });

/** Le clone local de l'espace sur le serveur de julien.h. */
export const localRepo = (ws: Ws) => join(DATA, "julien.h", "workspaces", ws.id, "repo");
/** Refs d'un dépôt (toutes, ou sous `prefix`), avec leur commit. */
export const refs = (repo: string, prefix?: string) => git(repo, "for-each-ref", "--format=%(refname) %(objectname)", ...(prefix ? [prefix] : []));
/** Contenu d'un fichier à l'octet près (le `git` d'isolation.ts ôte le saut de ligne final). */
export const blob = (repo: string, ref: string, path: string) => execFileSync("git", ["-C", repo, "show", `${ref}:${path}`], { encoding: "utf8" });
/** La liste `entities` d'un `atlas.yaml`, lue par un vrai parseur YAML. */
export const metaEntities = (text: string) => JSON.parse(python("import sys,json,yaml; print(json.dumps(yaml.safe_load(sys.argv[1])['entities']))", text)) as string[];

/** Point de départ des scénarios qui ajoutent eux-mêmes un nom ou un périmètre. */
export function useEntityIds(work: string, compact = false) {
  python(`import sys,yaml
from pathlib import Path
from skifer_atlas.repo.layout import read_meta
root=Path(sys.argv[1])
path=root/"atlas.yaml"
data=yaml.safe_load(path.read_text(encoding="utf-8"))
data["entities"]=read_meta(root).entity_ids
path.write_text(yaml.safe_dump(data, sort_keys=False, allow_unicode=True,
                              default_flow_style=None if sys.argv[2]=="compact" else False), encoding="utf-8")`,
    work, compact ? "compact" : "bloc");
}

/** Copie isolée sur le serveur de julien.h, avec la liste d'identifiants en bloc ou compacte. */
export async function nordis(request: APIRequestContext, options: { compact?: boolean; secondReferent?: boolean } = {}) {
  return isolatedDemo(request, JULIEN, (work) => {
    useEntityIds(work, options.compact);
    if (options.secondReferent) {
      // Claire M. devient référente de tout l'espace : julien.h n'est plus seul référent.
      python("import sys,yaml; from pathlib import Path; p=Path(sys.argv[1])/'governance.yaml'; d=yaml.safe_load(p.read_text()); [m.update(roles=[{'role':'referent'}]) for m in d['members'] if m['account']=='claire.m']; p.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False))", work);
    }
  });
}

/** Ouvre l'Administration de `ws` en julien.h. */
export async function openAdmin(page: Page, ws: Ws) {
  await relay(page, JULIEN);
  await page.goto(`${ws.root}/administration`);
  await expect(page.getByRole("heading", { level: 1, name: "Administration — Groupe Nordis" })).toBeVisible();
  await expect(entities(page)).toBeVisible();
}

/** « + Entité », l'identifiant tapé au clavier, puis « Ajouter ». */
export async function typeEntity(page: Page, id: string) {
  await addEntity(page).click();
  await entityField(page).click();
  await page.keyboard.type(id);
  await expect(entityField(page)).toHaveValue(id);
}

/** Enregistre et attend la réponse, puis la relecture des paramètres si la proposition est fusionnée. */
export async function saveAndWait(page: Page): Promise<{ id: number; merged: boolean }> {
  const response = page.waitForResponse((r) => r.url().endsWith("/admin/governance") && r.request().method() === "POST");
  const reread = page.waitForResponse((r) => r.url().endsWith("/admin") && r.request().method() === "GET").catch(() => null);
  await save(page).click();
  const saved = await response;
  expect(saved.status(), await saved.text()).toBe(201);
  const body = await saved.json();
  if (body.merged) {
    await reread;
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  }
  return body;
}

/** WebKit et Chromium : l'identifiant saisi au clavier est validé à la frappe, corrigé, ajouté
 * avec le badge « Nouvelle », puis enregistré par le référent seul et fusionné. */
export async function typeAndSaveEntity(page: Page, request: APIRequestContext) {
  const ws = await nordis(request);
  const before = blob(ws.remote, "main", "atlas.yaml");
  await openAdmin(page, ws);
  await addEntity(page).click();
  const field = entityField(page);
  await expect(field).toHaveAccessibleDescription(HINT);
  await field.click();
  await page.keyboard.type("Nordis");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription(/minuscules/i);
  await expect(confirmEntity(page)).toBeDisabled();
  for (let i = 0; i < "Nordis".length; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type("nordis it");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(confirmEntity(page)).toBeDisabled();
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("-it");
  await expect(field).toHaveValue(NEW);
  await expect(field).not.toHaveAttribute("aria-invalid", "true");
  await expect(field).toHaveAccessibleDescription(HINT);
  await confirmEntity(page).click();
  await expect(entityItem(page, NEW).getByText("Nouvelle", { exact: true })).toBeVisible();
  await expect(save(page)).toBeEnabled();
  await expect(save(page)).toHaveText("Enregistrer et fusionner");
  const saved = await saveAndWait(page);
  expect(saved.merged).toBe(true);
  await expect(page.getByText(`Paramètres enregistrés : proposition n° ${saved.id} fusionnée sans revue.`)).toBeVisible();
  await expect(entityItem(page, NEW)).toBeVisible();
  await expect(entityItem(page, NEW).getByText("Nouvelle", { exact: true })).toHaveCount(0);
  const after = blob(ws.remote, "main", "atlas.yaml");
  expect(metaEntities(after)).toEqual([...metaEntities(before), NEW]);
  expect(after.replace(new RegExp(`^- ${NEW}\\n`, "m"), "")).toBe(before);
  return ws;
}
