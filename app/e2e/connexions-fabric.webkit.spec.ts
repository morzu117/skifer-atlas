import { expect } from "@playwright/test";
import { seriousViolations } from "./demo";
import { test } from "./isolation";
import {
  authorizeIn, chooseFabric, configure, connectButton, connectedCell, rowConnect, rowReconnect, editThenRemove, expectEntraAuthorize, expectNoToken, fillFabric,
  neverCell, openConnections, POINT, REFUSALS, watchResponses,
} from "./connexions-fabric.gestes";
import { oauthPortFreed, rowOf } from "./modifier-point.gestes";

// Connexion Microsoft Fabric sous WebKit, le moteur de la vue Tauri sous macOS (plan 0026,
// règle 5) : saisie des champs Fabric au clavier, GUID refusé, fenêtre d'autorisation du faux
// Entra, refus AADSTS traduit, révocation locale. Même préparation et mêmes gestes que
// connexions-fabric.spec.ts (connexions-fabric.gestes.ts).

test.afterEach(async ({ request }) => { await configure(request); });

test("[S-0046-01] [S-0046-02] [S-0046-03] WebKit : champs Fabric saisis au clavier, GUID refusé puis corrigé, brouillon connecté avec Microsoft", async ({ page, request }) => {
  await openConnections(page, request);
  const responses = watchResponses(page);
  const { form, fields } = await chooseFabric(page, "nordis-fr");
  await expect(fields.id).toHaveValue("fab-fr");
  await fillFabric(page, fields, { tenant: "pas-un-guid" });
  await expect(fields.tenant).toHaveAccessibleDescription("Format GUID attendu.");
  await expect(connectButton(form)).toBeDisabled();
  await expect(form.getByRole("button", { name: "Proposer le point d'accès" })).toBeDisabled();
  expect(await seriousViolations(page)).toEqual([]);
  await fillFabric(page, fields);
  await expect(form.getByText("Format GUID attendu.")).toHaveCount(0);

  const { authorize } = await authorizeIn(page, () => connectButton(form).click());
  expectEntraAuthorize(authorize);
  await expect(form.getByText("Connecté : le token est rangé dans votre coffre, sous fab-fr.")).toBeVisible();
  await expectNoToken(page);
  await responses.expectNoToken();
});

test("[S-0046-04] [S-0046-05] [S-0046-06] WebKit : ligne fab-fr, refus AADSTS650052 traduit, puis « Se connecter avec Microsoft » à Entrée, « Révoquer » à Entrée : seul le coffre local est effacé", async ({ page, request }) => {
  await openConnections(page, request, [POINT]);
  const responses = watchResponses(page);
  const line = rowOf(page, "fab-fr");
  await expect(line).toContainText("nordis-fr · OAuth Entra");
  await expect(neverCell(line)).toBeVisible();

  await configure(request, { error: REFUSALS[0].raw });
  await authorizeIn(page, () => rowConnect(line, "fab-fr").click(), /Connexion refusée/);
  await expect(line.getByRole("alert")).toHaveText("Principal Azure SQL Database absent : Étape 3 du mode opératoire : créer le principal de service Azure SQL Database.");
  await expect(neverCell(line)).toBeVisible();
  await oauthPortFreed();
  await configure(request);

  await rowConnect(line, "fab-fr").focus();
  await authorizeIn(page, () => page.keyboard.press("Enter"));
  await expect(connectedCell(line)).toBeVisible();
  await expect(line.getByRole("alert")).toHaveCount(0);
  await expectNoToken(page);
  expect(await seriousViolations(page)).toEqual([]);
  await oauthPortFreed();

  await line.getByRole("button", { name: "Révoquer Microsoft Fabric · fab-fr" }).focus();
  await page.keyboard.press("Enter");
  await expect(line.getByRole("status")).toHaveText("Accès retiré du coffre local ; le jeton Microsoft ne peut pas être révoqué ici.");
  await expect(neverCell(line)).toBeVisible();
  await page.reload();
  await expect(neverCell(rowOf(page, "fab-fr"))).toBeVisible();
  await expectNoToken(page);
  await responses.expectNoToken();
});

test("[S-0046-07] WebKit : « Modifier » fab-fr, base changée au clavier et fusionnée, puis « Retirer » : la ligne disparaît", async ({ page, request }) => {
  await editThenRemove(page, request);
});

test("[S-0046-08] WebKit : session expirée, « Reconnecter » à Entrée rouvre l'autorisation et reconnecte", async ({ page, request }) => {
  await configure(request, { expires_in: 0, refuse_refresh: true });
  await openConnections(page, request, [POINT]);
  const line = rowOf(page, "fab-fr");
  await authorizeIn(page, () => rowConnect(line, "fab-fr").click());
  await expect(line.getByRole("cell", { name: /Session expirée/ })).toBeVisible();
  await expect(rowReconnect(line, "fab-fr")).toHaveText("Reconnecter");
  await oauthPortFreed();
  await configure(request);
  await rowReconnect(line, "fab-fr").focus();
  await authorizeIn(page, () => page.keyboard.press("Enter"));
  await expect(connectedCell(line)).toBeVisible();
  await expectNoToken(page);
});
