import { expect } from "@playwright/test";
import { seriousViolations } from "./demo";
import { test } from "./isolation";
import { authorizeIn, configure, connected, expectNoSecret, openConnections, row, SECRET, secretField, watchSecret } from "./connexions-bigquery.gestes";

// Connexion BigQuery sous WebKit, le moteur de la vue Tauri sous macOS (plan 0026, règle 5) :
// champ masqué, envoi au clavier, fenêtre d'autorisation, révocation. Même préparation et mêmes
// gestes que connexions-bigquery.spec.ts (connexions-bigquery.gestes.ts).

const NAME = "BigQuery · bq-groupe";

test.afterEach(async ({ request }) => { await configure(request); });

test("[S-0037-01] [S-0037-02] WebKit : secret saisi et envoyé avec Entrée, autorisation, test ; après « Révoquer », le secret est redemandé", async ({ page, request }) => {
  await openConnections(page, request);
  const seen = watchSecret(page, SECRET);
  const line = row(page);
  await line.getByRole("button", { name: `Se connecter à ${NAME}` }).focus();
  await page.keyboard.press("Enter");
  const field = secretField(page);
  await expect(field).toHaveAttribute("type", "password");
  expect(await seriousViolations(page)).toEqual([]);
  await field.click();
  await page.keyboard.type(SECRET);
  await authorizeIn(page, () => page.keyboard.press("Enter"));
  await expect(connected(page)).toBeVisible();
  await expect(secretField(page)).toHaveCount(0);
  expect(seen.authorizations).toEqual([{}, { client_secret: SECRET }]);
  await expectNoSecret(page);

  await line.getByRole("button", { name: `Tester ${NAME}` }).click();
  await expect(line.getByText(/^Connexion OK · \d+ ms$/)).toBeVisible();
  await page.reload();
  await expect(connected(page)).toBeVisible();

  // ADR 0079 : le secret est supprimé à la révocation.
  await line.getByRole("button", { name: `Révoquer ${NAME}` }).focus();
  await page.keyboard.press("Enter");
  await expect(line.getByRole("cell", { name: "Jamais connecté" })).toBeVisible();
  await line.getByRole("button", { name: `Se connecter à ${NAME}` }).click();
  await expect(secretField(page)).toHaveValue("");
  expect(seen.authorizations).toEqual([{}, { client_secret: SECRET }, {}]);
  expect(seen.leaks).toEqual([]);
  await expectNoSecret(page);
});
