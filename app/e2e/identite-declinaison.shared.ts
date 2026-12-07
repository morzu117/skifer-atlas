import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { API, seriousViolations } from "./demo";
import { git, isolatedDemo } from "./isolation";

// ADR 0086 (issue #249) : l'identifiant d'une déclinaison est `<variant_of.id>--<entity>`,
// son entité appartient à `atlas.yaml`, et l'identifiant du document est celui du brouillon
// ouvert. Le geste réel de l'issue : une déclinaison allemande créée depuis la fiche, dont le
// YAML est remplacé, dans la vue YAML, par une copie adaptée de la déclinaison française qui
// garde `entity: nordis-fr`. Les messages attendus sont ceux de l'ADR, de l'issue et de
// `app/src/messages.ts`.

type Run = (args: { page: Page; request: APIRequestContext }) => Promise<void>;
export type Scenario = [string, Run];
type Ws = Awaited<ReturnType<typeof isolatedDemo>>;

export const bottom = (page: Page) => page.getByRole("region", { name: "Validation du document" });
export const errors = (page: Page) => bottom(page).getByRole("listitem").filter({ hasText: "ERREUR" });
export const yamlView = (page: Page) => page.getByRole("textbox", { name: /^YAML de / });
export const submitButton = (page: Page) => page.getByRole("button", { name: "Soumettre la proposition" });
export const MISMATCH = "L'identifiant revenu-net--nordis-de ne correspond pas à l'entité nordis-fr : attendu revenu-net--nordis-fr.";

/** Coller `text` à la place de tout le YAML : tout sélectionner au clavier, puis l'événement
 * `paste` qu'un Cmd+V envoie à l'éditeur (CodeMirror lit `clipboardData`). Le presse-papiers
 * du système n'est pas utilisé : WebKit sans interface n'y donne pas accès aux tests. */
export async function pasteYaml(page: Page, yaml: Locator, text: string) {
  await yaml.click();
  await page.keyboard.press("ControlOrMeta+A");
  await yaml.evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

/** Remplace, au clavier, la fin de la ligne `line` de la vue YAML : clic sur la ligne, Fin,
 * effacement des `erase` derniers caractères, frappe de `typed`. */
export async function retype(page: Page, yaml: Locator, line: string, erase: number, typed: string) {
  const exact = new RegExp(`^\\s*${line.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
  await yaml.locator(".cm-line").filter({ hasText: exact }).first().click();
  await page.keyboard.press("End");
  for (let i = 0; i < erase; i++) await page.keyboard.press("Backspace");
  await page.keyboard.type(typed);
}

export const branches = (ws: Ws) => git(ws.remote, "for-each-ref", "--format=%(refname)", "refs/heads");
export async function proposalCount(request: APIRequestContext, ws: Ws) {
  const listed = await request.get(`${ws.api}/proposals?status=all`);
  expect(listed.ok(), await listed.text()).toBe(true);
  return ((await listed.json()) as unknown[]).length;
}

/** Groupe Nordis isolé, sans déclinaison allemande de Revenu net : nordis-de est libre, comme
 * dans l'espace de l'issue au moment de « Créer une déclinaison ». */
export async function demoWithoutGermanVariant(request: APIRequestContext) {
  return isolatedDemo(request, API, (work) => rmSync(join(work, "variants", "revenu-net", "nordis-de.yaml")));
}

export function identityScenarios(): Scenario[] {
  return [["[S-0086-01] déclinaison créée depuis la fiche puis remplacée par un YAML collé dont l'entité diverge : problème signalé, soumission bloquée sans proposition ; corriger la ligne entity permet la soumission", async ({ page, request }) => {
    const ws = await demoWithoutGermanVariant(request);
    const proposalsBefore = await proposalCount(request, ws);
    const branchesBefore = branches(ws);

    // Création depuis la fiche, comme dans l'issue.
    await page.goto(`${ws.root}/fiche/revenu-net?tab=declinaisons`);
    await page.getByRole("link", { name: "Créer une déclinaison" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Nouvelle déclinaison de revenu-net" })).toBeVisible();
    await page.getByLabel(/^Entité/).selectOption("nordis-de");
    await page.getByLabel(/^Justification/).fill("Règle allemande différente.");
    await page.getByRole("button", { name: "Créer et ouvrir l'éditeur" }).click();
    await expect(page).toHaveURL(/editeur\?from=revenu-net--nordis-de$/);
    await expect(page.getByRole("heading", { level: 1, name: /Revenu net · nordis-de : v1 · brouillon/ })).toBeVisible();

    // Copie de la déclinaison française, adaptée : l'identifiant et la version changent, la ligne entity reste.
    const french = readFileSync(join(ws.work, "variants", "revenu-net", "nordis-fr.yaml"), "utf8");
    const pasted = french.replace(/^ {2}id: revenu-net--nordis-fr$/m, "  id: revenu-net--nordis-de").replace(/^ {2}version: \d+$/m, "  version: 1");
    expect(pasted).toContain("  id: revenu-net--nordis-de\n");
    expect(pasted).toContain("\nentity: nordis-fr\n");

    await page.getByRole("button", { name: "Éditer en YAML" }).click();
    const yaml = yamlView(page);
    await expect(yaml).toContainText("schema_version: 1");
    await pasteYaml(page, yaml, pasted);
    await expect(yaml).toContainText("entity: nordis-fr");

    // La vérification à la frappe signale l'erreur bloquante qui nomme les deux valeurs.
    await expect(errors(page).filter({ hasText: MISMATCH })).toHaveCount(1);
    await expect(submitButton(page)).toHaveAttribute("aria-disabled", "true");
    // Le brouillon reste enregistrable pendant la correction (ADR 0086).
    await expect(page.getByText(/Enregistré .* \(local\)/)).toBeVisible();

    // Retour au canevas puis « Valider le graphe » : le même problème, dans l'onglet Problèmes.
    await page.getByRole("button", { name: "Revenir au canevas" }).click();
    await expect(page.getByRole("button", { name: "Éditer en YAML" })).toBeVisible();
    await page.getByRole("button", { name: "Valider le graphe" }).click();
    await expect(bottom(page).getByRole("tab", { name: /Problèmes/ })).toHaveAttribute("aria-selected", "true");
    await expect(errors(page).filter({ hasText: MISMATCH })).toHaveCount(1);

    // La soumission est bloquée par l'erreur : aucun panneau, aucune proposition, aucune branche.
    await submitButton(page).click({ force: true });
    await expect(page.getByRole("alert")).toContainText("Soumission bloquée : 1 erreur à corriger (onglet Problèmes).");
    await expect(page.getByRole("dialog", { name: "Soumettre la proposition" })).toHaveCount(0);
    await expect(page.getByText("La version de départ a changé")).toHaveCount(0);
    expect(await proposalCount(request, ws)).toBe(proposalsBefore);
    expect(branches(ws)).toBe(branchesBefore);
    expect(await seriousViolations(page)).toEqual([]);

    // Contournement de l'issue : remettre entity: nordis-de dans la vue YAML.
    await page.getByRole("button", { name: "Éditer en YAML" }).click();
    await expect(yamlView(page)).toContainText("entity: nordis-fr");
    await retype(page, yamlView(page), "entity: nordis-fr", 2, "de");
    await expect(yamlView(page)).toContainText("entity: nordis-de");
    await expect(errors(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Revenir au canevas" }).click();
    await expect(page.getByRole("button", { name: "Éditer en YAML" })).toBeVisible();

    await submitButton(page).click();
    const dialog = page.getByRole("dialog", { name: "Soumettre la proposition" });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(/Justification/).fill("Copie adaptée de la déclinaison française.");
    await dialog.getByRole("button", { name: "Soumettre" }).click();
    await expect(page.getByRole("heading", { name: /Proposition n° \d+ créée/ })).toBeVisible();
    // La démo a déjà une proposition sur nordis-de : la branche créée est la suivante.
    const summary = page.getByText(/Revenu net — nordis-de v1 · branche prop\/revenu-net-nordis-de-\d+/);
    await expect(summary).toBeVisible();
    const branch = (await summary.textContent())!.match(/prop\/revenu-net-nordis-de-\d+/)![0];
    expect(branchesBefore.split("\n")).not.toContain(`refs/heads/${branch}`);
    expect(await proposalCount(request, ws)).toBe(proposalsBefore + 1);
    expect(branches(ws).split("\n")).toContain(`refs/heads/${branch}`);
    const proposed = git(ws.remote, "show", `${branch}:variants/revenu-net/nordis-de.yaml`);
    expect(proposed).toMatch(/^entity: nordis-de$/m);
    expect(proposed).toMatch(/^ {2}id: revenu-net--nordis-de$/m);
    // Seule la déclinaison allemande est proposée : la française n'est pas touchée.
    expect(git(ws.remote, "diff", "--name-only", "main", branch)).toBe("variants/revenu-net/nordis-de.yaml");
  }]];
}
