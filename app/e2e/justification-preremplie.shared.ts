import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { API, seriousViolations } from "./demo";
import { git, isolatedDemo, python } from "./isolation";
import { bottom, branches, proposalCount, retype, submitButton, yamlView } from "./identite-declinaison.shared";

// Plan 0040, ADR 0088 : à la soumission d'une déclinaison, le champ « Justification » est
// pré-rempli par la justification de la déclinaison puis, après une ligne vide, une ligne
// par surcharge `- <nœud> · <libellé> — <justification>` (`- <nœud> — <justification>` sans
// libellé). Le texte attendu est calculé ici, d'après le plan, depuis le YAML de la
// déclinaison tel que le dépôt isolé le contient ; jamais depuis le code de l'app.

type Run = (args: { page: Page; request: APIRequestContext }) => Promise<void>;
export type Scenario = [string, Run];
export type Ws = Awaited<ReturnType<typeof isolatedDemo>>;
type Override = { node?: unknown; justification?: unknown; replace?: { label?: unknown } };
type Variant = { kind?: unknown; justification?: unknown; overrides?: Override[] };

export const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Soumettre la proposition" });
export const justificationField = (dialog: Locator) => dialog.getByLabel(/^Justification/);
export const MISSING = "Expliquer la modification aux validateurs.";
export const HELP = "Lue par les validateurs avec le diff.";
/** Fin du texte d'une zone de texte au clavier : Cmd+↓ sous macOS, Ctrl+Fin ailleurs. */
export const END_OF_TEXT = process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End";

export const variantPath = (ws: Ws, entity: string) => join(ws.work, "variants", "revenu-net", `${entity}.yaml`);
export const variantYaml = (ws: Ws, entity: string) => readFileSync(variantPath(ws, entity), "utf8");

/** Le YAML lu par PyYAML (le même lecteur que le serveur), rendu en JSON. */
export function parseYaml(text: string): Variant {
  return JSON.parse(python("import sys,json,yaml; print(json.dumps(yaml.safe_load(sys.argv[1])))", text)) as Variant;
}

/** Le texte pré-rempli selon le plan 0040 (section « Spécification »). */
export function expectedJustification(document: Variant): string {
  if (document.kind !== "variant") return "";
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const head = text(document.justification);
  const seen = new Set(head ? [head] : []);
  const lines: string[] = [];
  for (const override of document.overrides ?? []) {
    const why = text(override.justification);
    if (!why || seen.has(why)) continue;
    seen.add(why);
    const label = text(override.replace?.label);
    lines.push(`- ${String(override.node)}${label ? ` · ${label}` : ""} — ${why}`);
  }
  return [head, lines.join("\n")].filter(Boolean).join("\n\n");
}

/** L'éditeur de `id`, validé et prêt à soumettre. */
export async function openEditor(page: Page, ws: Ws, id: string, heading: RegExp | string) {
  await page.goto(`${ws.root}/editeur?from=${id}`);
  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  await waitChecked(page);
}

/** La vérification du document courant est finie : état « Compilable … » ou concept sans graphe. */
export async function waitChecked(page: Page) {
  await expect(bottom(page).getByText(/Compilable|compilation non applicable/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Soumettre la proposition|Envoyer la révision)$/ })).not.toHaveAttribute("aria-disabled", "true");
}

/** Clic sur « Soumettre la proposition » ; si la vérification d'une modification n'est pas
 * encore revenue (« réessayer dans un instant »), l'utilisateur clique de nouveau. */
export async function openSubmit(page: Page) {
  const dialog = dialogOf(page);
  await expect(async () => {
    await submitButton(page).click();
    await expect(dialog).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(dialog.getByText("Préparation du récapitulatif…")).toHaveCount(0);
  return dialog;
}

/** Ferme le panneau par son bouton « Annuler ». */
export async function closeSubmit(page: Page) {
  const dialog = dialogOf(page);
  await dialog.getByRole("button", { name: "Annuler" }).click();
  await expect(dialog).toHaveCount(0);
}

/** Soumet le panneau ouvert, sans rien y taper ; rend le numéro de la proposition créée. */
export async function submitAsIs(page: Page) {
  const dialog = dialogOf(page);
  await dialog.getByRole("button", { name: "Soumettre" }).click();
  const heading = page.getByRole("heading", { name: /Proposition n° \d+ créée/ });
  await expect(heading).toBeVisible();
  return Number((await heading.textContent())!.match(/n° (\d+)/)![1]);
}

/** La justification de la proposition `n`, lue par l'API puis dans l'écran Propositions
 * (« Justification de l'auteur »), comparée au caractère près à `text`. */
export async function expectProposalJustification(page: Page, request: APIRequestContext, ws: Ws, n: number, text: string) {
  const detail = await request.get(`${ws.api}/proposals/${n}`);
  expect(detail.ok(), await detail.text()).toBe(true);
  const found = (await detail.json()) as { justification: string; branch: string };
  expect(found.justification).toBe(text);
  // Le message du commit de la branche porte lui aussi la justification.
  expect(git(ws.remote, "log", "-1", "--format=%B", found.branch)).toContain(text);
  await page.goto(`${ws.root}/propositions?n=${n}&status=open&domain=tous`);
  const why = page.getByRole("region", { name: "Proposition sélectionnée" }).getByRole("region", { name: "Justification de l'auteur" });
  await expect(why).toBeVisible();
  // « — » tant que le détail de la proposition n'est pas lu : le texte exact est attendu ensuite.
  await expect.poll(() => why.locator("p").first().evaluate((element) => element.textContent)).toBe(text);
}

export function retouchScenarios(): Scenario[] {
  return [["[S-0040-04] un texte retouché au clavier, panneau fermé puis rouvert, est repris tel quel, même après une surcharge modifiée ; la proposition porte la retouche", async ({ page, request }) => {
    const ws = await isolatedDemo(request, API);
    const generated = expectedJustification(parseYaml(variantYaml(ws, "nordis-fr")));
    expect(generated).toContain("\n\n- n03 · déduction des taxes — TVA française à 20 %.");
    const proposalsBefore = await proposalCount(request, ws);

    await openEditor(page, ws, "revenu-net--nordis-fr", /Revenu net · nordis-fr : v3 · brouillon/);
    let dialog = await openSubmit(page);
    const field = justificationField(dialog);
    await expect(field).toHaveValue(generated);

    // Retouche au clavier : fin du texte, effacement du point final, ajout d'une précision.
    await field.click();
    await page.keyboard.press(END_OF_TEXT);
    await page.keyboard.press("Backspace");
    await page.keyboard.type(", revue avec la comptabilité.");
    const retouched = `${generated.slice(0, -1)}, revue avec la comptabilité.`;
    await expect(field).toHaveValue(retouched);
    await closeSubmit(page);

    dialog = await openSubmit(page);
    await expect(justificationField(dialog)).toHaveValue(retouched);
    expect(await seriousViolations(page)).toEqual([]);
    await closeSubmit(page);

    // Une surcharge modifiée dans la vue YAML n'écrase pas la retouche.
    await page.getByRole("button", { name: "Éditer en YAML" }).click();
    await expect(yamlView(page)).toContainText("TVA française à 20 %.");
    await retype(page, yamlView(page), "justification: TVA française à 20 %.", 1, " (taux normal).");
    await expect(yamlView(page)).toContainText("TVA française à 20 % (taux normal).");
    await page.getByRole("button", { name: "Revenir au canevas" }).click();
    await expect(page.getByRole("button", { name: "Éditer en YAML" })).toBeVisible();
    await waitChecked(page);
    dialog = await openSubmit(page);
    await expect(justificationField(dialog)).toHaveValue(retouched);

    const n = await submitAsIs(page);
    expect(await proposalCount(request, ws)).toBe(proposalsBefore + 1);
    await expectProposalJustification(page, request, ws, n, retouched);
  }]];
}

export { branches, retype, submitButton, yamlView };
