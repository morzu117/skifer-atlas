import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { API, seriousViolations } from "./demo";
import { isolatedDemo, test } from "./isolation";
import { proposalCount } from "./identite-declinaison.shared";
import {
  branches, closeSubmit, dialogOf, expectedJustification, expectProposalJustification, HELP, justificationField,
  MISSING, openEditor, openSubmit, parseYaml, retouchScenarios, retype, submitAsIs, variantYaml,
  waitChecked, yamlView,
} from "./justification-preremplie.shared";

// Plan 0040 (ADR 0088) : justification de soumission pré-remplie pour une déclinaison. Chaque
// test travaille sur une copie isolée de Groupe Nordis, ouverte par anna.k (serveur principal).
// La retouche (S-0040-04) tourne aussi sous WebKit (justification-preremplie.webkit.spec.ts).

for (const [title, run] of retouchScenarios()) test(title, run);

test("[S-0040-01] déclinaison en surcharge : le champ s'ouvre avec la justification de la déclinaison puis une ligne par surcharge, et la soumission sans saisie porte exactement ce texte", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  const expected = expectedJustification(parseYaml(variantYaml(ws, "nordis-de")));
  // Le format du plan, sur la déclinaison allemande de la démo : n02 et n03 ont un libellé,
  // la surcharge de sémantique (semantics.timezone) n'en a pas.
  expect(expected).toBe([
    "En Allemagne, une commande expédiée est comptabilisée comme revenu avant sa validation comptable.",
    "",
    "- n02 · Factures validées ou expédiées — Règle locale de reconnaissance du revenu à l'expédition.",
    "- n03 · déduction des taxes — TVA allemande à 19 %.",
    "- semantics.timezone — Les journées comptables allemandes se clôturent à l'heure de Berlin.",
  ].join("\n"));
  const proposalsBefore = await proposalCount(request, ws);

  await openEditor(page, ws, "revenu-net--nordis-de", /revenu-net · nordis-de : v4 · brouillon/);
  const dialog = await openSubmit(page);
  const field = justificationField(dialog);
  await expect(field).toHaveValue(expected);
  await expect(field).toBeEditable();
  // Le reste du panneau ne change pas : champ requis, aide sous le champ.
  await expect(dialog.getByText("requis", { exact: true })).toBeVisible();
  await expect(dialog.getByText(HELP)).toBeVisible();
  await expect(dialog.getByText(MISSING)).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);

  const posted = page.waitForRequest((r) => r.method() === "POST" && r.url() === `${ws.api}/proposals`);
  const n = await submitAsIs(page);
  expect((JSON.parse((await posted).postData()!) as { justification: string }).justification).toBe(expected);
  expect(await proposalCount(request, ws)).toBe(proposalsBefore + 1);
  await expectProposalJustification(page, request, ws, n, expected);
});

test("[S-0040-01] une surcharge dont la justification répète une ligne précédente n'est pas répétée", async ({ page, request }) => {
  // n04 reprend la justification de n03 : le plan omet la ligne en double.
  const ws = await isolatedDemo(request, API, (work) => {
    const path = join(work, "variants", "revenu-net", "nordis-fr.yaml");
    const text = readFileSync(path, "utf8");
    const edited = text.replace("justification: Mois civil plutôt que fiscal pour le reporting local.", "justification: TVA française à 20 %.");
    expect(edited).not.toBe(text);
    writeFileSync(path, edited);
  });
  const expected = expectedJustification(parseYaml(variantYaml(ws, "nordis-fr")));
  expect(expected).toBe("La France applique la TVA à 20 % et clôture ses mois sur le calendrier civil.\n\n- n03 · déduction des taxes — TVA française à 20 %.");

  await openEditor(page, ws, "revenu-net--nordis-fr", /revenu-net · nordis-fr : v3 · brouillon/);
  const dialog = await openSubmit(page);
  await expect(justificationField(dialog)).toHaveValue(expected);
});

test("[S-0040-02] déclinaison from scratch : le champ contient la seule justification de la déclinaison", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  const document = parseYaml(variantYaml(ws, "nordis-es"));
  expect(document.overrides).toBeUndefined();
  const expected = expectedJustification(document);
  expect(expected).toBe("Le système de facturation espagnol publie directement un montant net par facture clôturée.");
  const proposalsBefore = await proposalCount(request, ws);

  await openEditor(page, ws, "revenu-net--nordis-es", /revenu-net · nordis-es : v2 · brouillon/);
  const dialog = await openSubmit(page);
  await expect(justificationField(dialog)).toHaveValue(expected);
  expect(await seriousViolations(page)).toEqual([]);

  const n = await submitAsIs(page);
  expect(await proposalCount(request, ws)).toBe(proposalsBefore + 1);
  await expectProposalJustification(page, request, ws, n, expected);
});

test("[S-0040-03] vidé au clavier, le champ bloque la soumission avec « Expliquer la modification aux validateurs. » et aucune proposition n'est créée", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  const expected = expectedJustification(parseYaml(variantYaml(ws, "nordis-fr")));
  const proposalsBefore = await proposalCount(request, ws);
  const branchesBefore = branches(ws);
  const posts: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && r.url() === `${ws.api}/proposals`) posts.push(r.url()); });

  await openEditor(page, ws, "revenu-net--nordis-fr", /revenu-net · nordis-fr : v3 · brouillon/);
  const dialog = await openSubmit(page);
  const field = justificationField(dialog);
  await expect(field).toHaveValue(expected);

  // Tout sélectionner puis effacer, au clavier.
  await field.click();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.press("Backspace");
  await expect(field).toHaveValue("");
  await dialog.getByRole("button", { name: "Soumettre" }).click();
  await expect(dialog.getByText(MISSING)).toBeVisible();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("heading", { name: /Proposition n° \d+ créée/ })).toHaveCount(0);
  expect(posts).toEqual([]);
  expect(await proposalCount(request, ws)).toBe(proposalsBefore);
  expect(branches(ws)).toBe(branchesBefore);
  expect(await seriousViolations(page)).toEqual([]);
});

test("[S-0040-04] un texte non retouché suit la justification d'une surcharge modifiée dans la vue YAML entre deux ouvertures", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  const yaml = variantYaml(ws, "nordis-fr");
  const before = expectedJustification(parseYaml(yaml));
  const after = expectedJustification(parseYaml(yaml.replace("justification: TVA française à 20 %.", "justification: TVA française à 20 % (taux normal).")));
  expect(after).not.toBe(before);
  expect(after).toContain("- n03 · déduction des taxes — TVA française à 20 % (taux normal).");

  await openEditor(page, ws, "revenu-net--nordis-fr", /revenu-net · nordis-fr : v3 · brouillon/);
  let dialog = await openSubmit(page);
  await expect(justificationField(dialog)).toHaveValue(before);
  await closeSubmit(page);

  await page.getByRole("button", { name: "Éditer en YAML" }).click();
  await expect(yamlView(page)).toContainText("TVA française à 20 %.");
  await retype(page, yamlView(page), "justification: TVA française à 20 %.", 1, " (taux normal).");
  await expect(yamlView(page)).toContainText("TVA française à 20 % (taux normal).");
  await page.getByRole("button", { name: "Revenir au canevas" }).click();
  await expect(page.getByRole("button", { name: "Éditer en YAML" })).toBeVisible();
  await waitChecked(page);

  dialog = await openSubmit(page);
  await expect(justificationField(dialog)).toHaveValue(after);
  const n = await submitAsIs(page);
  await expectProposalJustification(page, request, ws, n, after);
});

test("[S-0040-05] KPI et concept : le champ « Justification » s'ouvre vide, comme avant", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  await openEditor(page, ws, "revenu-net", "Revenu net : v5 · brouillon");
  let dialog = await openSubmit(page);
  await expect(justificationField(dialog)).toHaveValue("");
  await expect(dialog.getByText(HELP)).toBeVisible();
  await closeSubmit(page);

  await openEditor(page, ws, "commande", /brouillon/);
  dialog = await openSubmit(page);
  await expect(justificationField(dialog)).toHaveValue("");
  await expect(dialog.getByText(HELP)).toBeVisible();
});

test("[S-0040-05] révision d'une proposition de déclinaison : « Envoyer la révision » ouvre une note facultative vide", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  // La n° 5 de la démo est la déclinaison allemande d'anna.k (examples/propositions-nordis.py).
  await page.goto(`${ws.root}/propositions?n=5&status=open&domain=tous`);
  const selection = page.getByRole("region", { name: "Proposition sélectionnée" });
  await expect(selection).toBeVisible();
  await selection.getByRole("link", { name: "Modifier ma proposition" }).click();
  await expect(page).toHaveURL(/\/editeur\?.*proposal=5/);
  await expect(page.getByRole("heading", { level: 1, name: /Révision de la proposition n° 5/ })).toBeVisible();
  await waitChecked(page);

  const revision = page.getByRole("dialog", { name: "Envoyer la révision" });
  await expect(async () => {
    await page.getByRole("button", { name: "Envoyer la révision" }).click();
    await expect(revision).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await expect(revision.getByLabel("Note facultative")).toHaveValue("");
  await expect(revision.getByLabel(/^Justification/)).toHaveCount(0);
  await expect(dialogOf(page)).toHaveCount(0);
});
