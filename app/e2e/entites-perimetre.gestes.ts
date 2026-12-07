import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { python } from "./isolation";
import { blob, entities, entityItem, nordis, openAdmin, save, saveAndWait } from "./entites.gestes";

// Plan 0044, point 1 (ADR 0092) : le nom lisible et le périmètre d'une entité, saisis dans
// l'Administration. Gestes partagés par entites-perimetre.spec.ts (Chromium) et
// entites-perimetre.webkit.spec.ts (WebKit, le moteur de la vue Tauri sous macOS). julien.h,
// seul référent de l'espace de démonstration, sur son propre serveur (8795) : chaque scénario
// a sa copie isolée de Groupe Nordis (entites.gestes.ts › `nordis`).
// Oracle : plan 0044 (critères 1 à 5), ADR 0092, 0089 et 0012, guide de style 10.7 et maquette 10.7.

export const NAME = "Nordis Allemagne";
export const PERIMETER = "entite:equals:DE";
/** Ligne de justification rédigée par l'Administration (plan 0044, « Administration »). */
export const JUSTIFICATION = `Entité « nordis-de » : nom « ${NAME} », périmètre ${PERIMETER}.`;

export const labelField = (page: Page) => entities(page).getByLabel("Nom lisible", { exact: true });
export const perimeterField = (page: Page) => entities(page).getByLabel("Périmètre", { exact: true });
export const editEntity = (page: Page, id: string) => entityItem(page, id).getByRole("button", { name: `Modifier l'entité ${id}`, exact: true });
export const applyEntity = (page: Page) => entities(page).getByRole("button", { name: "Appliquer", exact: true });

/** La liste `entities` d'un `atlas.yaml`, lue par un vrai parseur YAML : identifiants ou objets. */
export const parsedEntities = (text: string) => JSON.parse(python("import sys,json,yaml; print(json.dumps(yaml.safe_load(sys.argv[1])['entities']))", text)) as unknown[];

/** Index des lignes qui diffèrent entre deux textes de même nombre de lignes. */
export function changedLines(before: string, after: string): number[] {
  const a = before.split("\n");
  const b = after.split("\n");
  expect(b.length, "même nombre de lignes").toBe(a.length);
  return a.flatMap((line, index) => (line === b[index] ? [] : [index]));
}

/** Tape `text` au clavier dans le champ, après un clic. */
export async function typeInto(page: Page, field: ReturnType<typeof labelField>, text: string) {
  await field.click();
  await page.keyboard.type(text);
}

/** Chromium et WebKit : « Modifier » sur nordis-de, le nom puis le périmètre tapés au clavier
 * (une forme mal formée d'abord, refusée à la frappe puis corrigée), « Appliquer », puis
 * « Enregistrer et fusionner » par le référent seul. `atlas.yaml` sur `main` du distant porte
 * la forme objet pour nordis-de seulement, le reste à l'octet près. */
export async function nameAndPerimeterMerged(page: Page, request: APIRequestContext) {
  const ws = await nordis(request);
  const before = blob(ws.remote, "main", "atlas.yaml");
  expect(parsedEntities(before)).toEqual(["nordis-fr", "nordis-de", "nordis-es"]);
  await openAdmin(page, ws);
  await expect(save(page)).toBeDisabled();

  await editEntity(page, "nordis-de").click();
  await expect(labelField(page)).toHaveValue("");
  await expect(perimeterField(page)).toHaveValue("");
  // Pas de champ d'identifiant : l'identifiant ne se renomme pas (ADR 0092).
  await expect(entities(page).getByLabel("Identifiant de l'entité")).toHaveCount(0);
  await expect(perimeterField(page)).toHaveAccessibleDescription(/Une condition par ligne/);
  await expect(perimeterField(page)).toHaveAccessibleDescription(/entite:equals:DE/);
  // Tant que le formulaire de l'entité est ouvert, rien ne s'enregistre.
  await expect(save(page)).toBeDisabled();

  await typeInto(page, labelField(page), NAME);
  await expect(labelField(page)).toHaveValue(NAME);
  await typeInto(page, perimeterField(page), "entite=DE");
  await expect(perimeterField(page)).toHaveAttribute("aria-invalid", "true");
  await expect(perimeterField(page)).toHaveAccessibleDescription(/invalide/i);
  await expect(applyEntity(page)).toBeDisabled();
  for (let i = 0; i < "=DE".length; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type(":equals:DE");
  await expect(perimeterField(page)).toHaveValue(PERIMETER);
  await expect(perimeterField(page)).not.toHaveAttribute("aria-invalid", "true");
  await expect(perimeterField(page)).toHaveAccessibleDescription(/Une condition par ligne/);
  await expect(applyEntity(page)).toBeEnabled();
  await applyEntity(page).click();
  await expect(labelField(page)).toHaveCount(0);
  await expect(entityItem(page, "nordis-de")).toContainText(NAME);
  await expect(entityItem(page, "nordis-fr")).not.toContainText(NAME);

  await expect(save(page)).toBeEnabled();
  await expect(save(page)).toHaveText("Enregistrer et fusionner");
  const saved = await saveAndWait(page);
  expect(saved.merged).toBe(true);
  await expect(page.getByText(`Paramètres enregistrés : proposition n° ${saved.id} fusionnée sans revue.`)).toBeVisible();

  const after = blob(ws.remote, "main", "atlas.yaml");
  expect(parsedEntities(after)).toEqual(["nordis-fr", { id: "nordis-de", label: NAME, perimeter: [PERIMETER] }, "nordis-es"]);
  // Seule la ligne de nordis-de change ; le reste du fichier est identique à l'octet près.
  expect(changedLines(before, after)).toEqual([before.split("\n").indexOf("- nordis-de")]);
  const detail = await (await request.get(`${ws.api}/proposals/${saved.id}`)).json();
  expect(detail.justification).toContain(JUSTIFICATION);
  return { ws, saved, before, after };
}
