import { expect } from "@playwright/test";
import { seriousViolations } from "./demo";
import { AUTH_API, isolatedDemo, relay, test } from "./isolation";
import { editButton, editDbxFrToGroupe, editPanel, openConnections, typeInto } from "./modifier-point.gestes";

// Plan 0043 sous WebKit, le moteur de la vue Tauri sous macOS (plan 0026) : la saisie dans le
// panneau « Modifier le point d'accès ». Mêmes gestes que modifier-point.spec.ts
// (modifier-point.gestes.ts), sur une copie isolée de Groupe Nordis (julien.h, 8793).

test.beforeEach(async ({ page }) => { await relay(page, AUTH_API); });

test("[S-0043-01] WebKit : « Modifier » dbx-fr, entité « Groupe », justification au clavier ; une fois fusionnée, la ligne affiche « Groupe »", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API);
  await editDbxFrToGroupe(page, request, ws);
});

test("[S-0043-02] WebKit : identifiant figé au clavier ; un champ changé puis remis rend « Proposer la modification » inactif", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API);
  await openConnections(page, ws);
  await editButton(page, "dbx-fr").click();
  const panel = editPanel(page, "dbx-fr");
  const submit = panel.getByRole("button", { name: "Proposer la modification" });
  await typeInto(page, panel.getByRole("textbox", { name: "Justification" }), "Aucun changement.");
  await expect(submit).toBeDisabled();
  expect(await seriousViolations(page)).toEqual([]);

  const id = panel.getByRole("textbox", { name: "Identifiant" });
  await id.click();
  await page.keyboard.type("-bis");
  await expect(id).toHaveValue("dbx-fr");
  await expect(panel.getByRole("combobox", { name: /Plateforme/ })).toBeDisabled();

  const schema = panel.getByRole("textbox", { name: "Schéma" });
  await schema.click();
  await page.keyboard.press("End");
  await page.keyboard.type("_v2");
  await expect(schema).toHaveValue("gold.finance_v2");
  await expect(submit).toBeEnabled();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Backspace");
  await expect(schema).toHaveValue("gold.finance");
  await expect(submit).toBeDisabled();
});
