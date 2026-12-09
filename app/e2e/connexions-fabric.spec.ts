import { expect } from "@playwright/test";
import { seriousViolations } from "./demo";
import { test } from "./isolation";
import {
  authorizeIn, chooseFabric, CLIENT, configure, connectButton, connectedCell, DATABASE, editThenRemove, expectEntraAuthorize, expectNoToken,
  fabricFields, fillFabric, HOST, neverCell, openConnections, panel, POINT, REFUSALS, SCHEMA, TENANT, typeInto, watchResponses,
} from "./connexions-fabric.gestes";
import { mergeFromProposals, oauthPortFreed, openConnections as reopen, openedProposal, pointsOnMain, remoteState, rowOf } from "./modifier-point.gestes";

// Plan 0046, point 3 : la connexion Microsoft Fabric dans l'écran Connexions, par les gestes de
// l'utilisateur, contre le faux Entra (8788). Oracles : le plan 0046 (point 3, critère 4),
// l'ADR 0094 (client public PKCE sans secret, tenant et ID d'application déclarés), le guide de
// style (« Fabric dans Connexions », spec 10.6), la maquette 10.6 et le mode opératoire
// docs/guides/fabric-mode-operatoire.md (étapes citées par les refus Entra).

test.afterEach(async ({ request }) => { await configure(request); });

test("[S-0046-01] panneau : Microsoft Fabric demande serveur SQL, base, schéma, entité ou Groupe, ID de l'annuaire et ID d'application, avec les aides du mode opératoire et « Se connecter avec Microsoft »", async ({ page, request }) => {
  await openConnections(page, request);
  await page.getByRole("button", { name: "Ajouter un point d'accès" }).click();
  const form = panel(page);
  const fields = fabricFields(form);
  await expect(fields.platform.getByRole("option", { name: "Microsoft Fabric", exact: true })).toBeEnabled();
  await chooseFabric(page, "nordis-fr");
  await expect(fields.id).toHaveValue("fab-fr");

  for (const field of [fields.server, fields.database, fields.schema, fields.tenant, fields.client]) await expect(field).toBeVisible();
  for (const field of [fields.database, fields.tenant, fields.client]) await expect(field).toHaveAttribute("aria-required", "true");
  // Aides du mode opératoire : étape 4 pour le serveur et la base, étape 2.6 pour les identifiants.
  await expect(fields.server).toHaveAccessibleDescription(/mode opératoire/);
  await expect(fields.database).toHaveAccessibleDescription(/Warehouse ou du Lakehouse.*mode opératoire/);
  await expect(fields.tenant).toHaveAccessibleDescription(/2\.6/);
  await expect(fields.client).toHaveAccessibleDescription(/2\.6/);
  // Entité ou « Groupe ».
  expect((await fields.entity.locator("option").allInnerTexts()).map((t) => t.trim())).toContain("Groupe");
  await fields.entity.selectOption({ label: "Groupe" });
  await expect(fields.id).toHaveValue("fab-groupe");

  // Rien des autres plateformes : ni hôte Databricks, ni SQL warehouse, ni projet, ni secret.
  await expect(form.getByRole("textbox", { name: "Hôte" })).toHaveCount(0);
  await expect(form.getByRole("textbox", { name: "SQL warehouse" })).toHaveCount(0);
  await expect(form.getByRole("textbox", { name: /^Projet/ })).toHaveCount(0);
  await expect(form.getByRole("button", { name: "S'authentifier avec OAuth" })).toHaveCount(0);
  await expect(connectButton(form)).toBeVisible();
  await expect(connectButton(form)).toBeDisabled(); // rien n'est encore saisi
  await expectNoToken(page);
  expect(await seriousViolations(page)).toEqual([]);
});

test("[S-0046-01] panneau : les exemples des champs Fabric sont ceux de la maquette 10.6", async ({ page, request }) => {
  await openConnections(page, request);
  const { fields } = await chooseFabric(page, "nordis-fr");
  // Maquette 10.6, section « Champs Microsoft Fabric ». Toutes les attentes sont relevées.
  await expect.soft(fields.server).toHaveAttribute("placeholder", "…datawarehouse.fabric.microsoft.com");
  await expect.soft(fields.database).toHaveAttribute("placeholder", "Warehouse ou Lakehouse");
  await expect.soft(fields.schema).toHaveAttribute("placeholder", "finance");
  await expect.soft(fields.tenant).toHaveAttribute("placeholder", "GUID");
  await expect.soft(fields.client).toHaveAttribute("placeholder", "GUID");
});

test("[S-0046-02] panneau : ID de l'annuaire ou ID d'application qui n'est pas un GUID, base manquante ; « Se connecter avec Microsoft », « Tester la connexion » et « Proposer » inactifs", async ({ page, request }) => {
  await openConnections(page, request);
  const { form, fields } = await chooseFabric(page, "nordis-fr");
  const connect = connectButton(form);
  const tryIt = form.getByRole("button", { name: "Tester la connexion" });
  const propose = form.getByRole("button", { name: "Proposer le point d'accès" });
  await fillFabric(page, fields);
  await typeInto(page, fields.justification, "Point d'accès Fabric de nordis-fr.");
  for (const button of [connect, tryIt, propose]) await expect(button).toBeEnabled();

  // ID de l'annuaire, puis ID d'application, qui ne sont pas des GUID.
  for (const field of [fields.tenant, fields.client]) {
    const valid = await field.inputValue();
    await typeInto(page, field, "nordis-tenant");
    await expect(field).toHaveAttribute("aria-invalid", "true");
    await expect(field).toHaveAccessibleDescription("Format GUID attendu.");
    for (const button of [connect, tryIt, propose]) await expect(button).toBeDisabled();
    expect(await seriousViolations(page)).toEqual([]);
    await typeInto(page, field, valid);
    await expect(field).not.toHaveAttribute("aria-invalid", "true");
    await expect(form.getByText("Format GUID attendu.")).toHaveCount(0);
  }
  for (const button of [connect, tryIt, propose]) await expect(button).toBeEnabled();

  // Base manquante : elle est requise (ADR 0094 : un point d'accès désigne une base).
  await expect(fields.database).toHaveAccessibleName(/requis/);
  await typeInto(page, fields.database, "");
  for (const button of [connect, tryIt, propose]) await expect(button).toBeDisabled();
  await typeInto(page, fields.database, DATABASE);
  for (const button of [connect, tryIt, propose]) await expect(button).toBeEnabled();
});

test("[S-0046-02] panneau : un serveur qui n'est pas en *.datawarehouse.fabric.microsoft.com est refusé, avec la raison ; ni fenêtre d'autorisation ni proposition", async ({ page, request }) => {
  const ws = await openConnections(page, request);
  const state = remoteState(ws.remote);
  let popups = 0;
  page.on("popup", () => { popups += 1; });
  const { form, fields } = await chooseFabric(page, "nordis-fr");
  await fillFabric(page, fields, { server: "adb-1234567890.azuredatabricks.net" });
  await typeInto(page, fields.justification, "Point d'accès Fabric de nordis-fr.");

  // Plan 0046, point 2 : « host » est un serveur SQL *.datawarehouse.fabric.microsoft.com.
  const authorized = page.waitForResponse((r) => r.url().endsWith(`/workspaces/${ws.id}/access-point-draft/authorize`) && r.request().method() === "POST");
  await connectButton(form).click();
  expect((await authorized).status()).toBe(422);
  const refusedConnect = form.getByRole("alert").first();
  await expect(refusedConnect).toBeVisible();
  await expect(form.getByText(/Terminez la connexion dans le navigateur/)).toHaveCount(0);

  const declared = page.waitForResponse((r) => r.url().endsWith(`/workspaces/${ws.id}/connections`) && r.request().method() === "POST");
  await form.getByRole("button", { name: "Proposer le point d'accès" }).click();
  const refusal = await declared;
  expect(refusal.status()).toBe(422);
  // Le serveur donne la raison dans le détail de sa réponse.
  expect(JSON.stringify(await refusal.json())).toContain("« host » Fabric doit désigner un serveur SQL Fabric");
  await expect(form.getByRole("alert")).toHaveCount(2);
  await expect(form.getByText(/^Proposition n° \d+ ouverte\./)).toHaveCount(0);
  await expect(form).not.toContainText(/Traceback|"detail"/);
  expect(remoteState(ws.remote)).toEqual(state);
  expect(popups).toBe(0);

  // Le refus dit quoi corriger (ADR 0013 : message traduit ; messages.ts : ce qui s'est passé,
  // et quoi faire) : le serveur SQL doit être un point de terminaison Fabric.
  for (const alert of await form.getByRole("alert").all()) await expect.soft(alert).toContainText(/datawarehouse\.fabric\.microsoft\.com|serveur SQL Fabric/);
});

test("[S-0046-03] panneau : brouillon connecté par « Se connecter avec Microsoft », proposé puis fusionné ; la ligne porte « Microsoft Fabric · OAuth Entra »", async ({ page, request }) => {
  const ws = await openConnections(page, request);
  const responses = watchResponses(page);
  const { form, fields } = await chooseFabric(page, "nordis-de");
  await expect(fields.id).toHaveValue("fab-de");
  await fillFabric(page, fields);

  const { authorize, returned } = await authorizeIn(page, () => connectButton(form).click());
  expectEntraAuthorize(authorize);
  expect(returned).not.toMatch(/access-fake|refresh-fake/);
  await expect(form.getByText("Connecté : le token est rangé dans votre coffre, sous fab-de.")).toBeVisible();
  await expect(form.getByRole("alert")).toHaveCount(0);
  await expectNoToken(page);
  expect(await seriousViolations(page)).toEqual([]);

  await typeInto(page, fields.justification, "Lakehouse nordis_es pour nordis-de.");
  await form.getByRole("button", { name: "Proposer le point d'accès" }).click();
  const n = await openedProposal(form);
  const before = pointsOnMain(ws.remote);
  expect(before["fab-de"]).toBeUndefined();

  await mergeFromProposals(page, ws, n);
  expect(pointsOnMain(ws.remote)["fab-de"]).toEqual({
    id: "fab-de", platform: "fabric", host: HOST, owner: "julien.h", database: DATABASE,
    tenant_id: TENANT, oauth_client_id: CLIENT, schema: SCHEMA, entity: "nordis-de",
  });
  await reopen(page, ws);
  const line = rowOf(page, "fab-de");
  await expect(line).toContainText("Microsoft Fabric");
  await expect(line).toContainText("nordis-de · OAuth Entra");
  await expect(line.getByRole("cell", { name: SCHEMA, exact: true })).toBeVisible();
  await expectNoToken(page);
  await responses.expectNoToken();
});

test("[S-0046-04] ligne : « Se connecter avec Microsoft » contre le faux Entra, « Connecté » qui tient au rechargement ; aucun jeton dans la page ni dans les réponses", async ({ page, request }) => {
  await openConnections(page, request, [POINT]);
  const responses = watchResponses(page);
  const line = rowOf(page, "fab-fr");
  await expect(line).toContainText("Microsoft Fabric");
  await expect(line).toContainText("nordis-fr · OAuth Entra");
  await expect(line.getByRole("cell", { name: SCHEMA, exact: true })).toBeVisible();
  await expect(neverCell(line)).toBeVisible();
  await expect(connectButton(line)).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);

  const { authorize, returned } = await authorizeIn(page, () => connectButton(line).click());
  expectEntraAuthorize(authorize);
  expect(returned).toMatch(/^http:\/\/localhost:8020\/?\?/);
  expect(returned).not.toMatch(/access-fake|refresh-fake/);
  await expect(connectedCell(line)).toBeVisible();
  await expect(line.getByRole("button", { name: "Révoquer Microsoft Fabric · fab-fr" })).toBeVisible();
  await expect(connectButton(line)).toHaveCount(0);
  await expect(line.getByRole("alert")).toHaveCount(0);
  // Fabric ne s'authentifie que par OAuth : pas de repli par token personnel.
  await expect(line.getByRole("button", { name: "Utiliser un token personnel" })).toHaveCount(0);
  await expectNoToken(page);
  expect(await seriousViolations(page)).toEqual([]);

  await page.reload();
  await expect(connectedCell(rowOf(page, "fab-fr"))).toBeVisible();
  await expectNoToken(page);
  await responses.expectNoToken();
});

test("[S-0046-05] refus Entra : AADSTS650052, 500113, 7000218, 65001 et 700016 traduits avec l'étape du mode opératoire ; la ligne reste « Jamais connecté », puis la connexion aboutit", async ({ page, request }) => {
  await openConnections(page, request, [POINT]);
  const responses = watchResponses(page);
  const line = rowOf(page, "fab-fr");
  for (const refusal of REFUSALS) {
    await configure(request, refusal.raw);
    await authorizeIn(page, () => connectButton(line).click(), /Connexion refusée/);
    const alert = line.getByRole("alert");
    await expect(alert).toContainText(refusal.step);
    await expect(alert).toContainText("mode opératoire");
    await expect(alert).not.toContainText(/The app|No reply address|client_assertion|has not consented|was not found/);
    await expect(alert).not.toContainText(/Traceback|"detail"/);
    await expect(neverCell(line)).toBeVisible();
    await expect(line.getByRole("button", { name: "Utiliser un token personnel" })).toHaveCount(0);
    await expect(connectButton(line)).toBeEnabled();
    expect(await seriousViolations(page)).toEqual([]);
    await oauthPortFreed();
  }
  // Les deux premiers, nommés par le plan : le texte attendu, mot pour mot.
  await configure(request, REFUSALS[0].raw);
  await authorizeIn(page, () => connectButton(line).click(), /Connexion refusée/);
  await expect(line.getByRole("alert")).toHaveText("Principal Azure SQL Database absent : Étape 3 du mode opératoire : créer le principal de service Azure SQL Database.");
  await oauthPortFreed();
  await configure(request, REFUSALS[1].raw);
  await authorizeIn(page, () => connectButton(line).click(), /Connexion refusée/);
  await expect(line.getByRole("alert")).toHaveText("URI de redirection absente : Étape 2.2 du mode opératoire : ajouter la plateforme Applications mobiles et de bureau avec http://localhost.");
  await oauthPortFreed();

  // Rien n'est allé au coffre : après rechargement, toujours « Jamais connecté ».
  await page.reload();
  await expect(neverCell(rowOf(page, "fab-fr"))).toBeVisible();
  await configure(request);
  await authorizeIn(page, () => connectButton(rowOf(page, "fab-fr")).click());
  await expect(connectedCell(rowOf(page, "fab-fr"))).toBeVisible();
  await expect(rowOf(page, "fab-fr").getByRole("alert")).toHaveCount(0);
  await expectNoToken(page);
  await responses.expectNoToken();
});

test("[S-0046-06] « Révoquer » : seul le coffre local est effacé, la ligne revient à « Jamais connecté », y compris après rechargement", async ({ page, request }) => {
  await openConnections(page, request, [POINT]);
  const line = rowOf(page, "fab-fr");
  await authorizeIn(page, () => connectButton(line).click());
  await expect(connectedCell(line)).toBeVisible();
  await oauthPortFreed();

  await line.getByRole("button", { name: "Révoquer Microsoft Fabric · fab-fr" }).click();
  // Guide de style, « Fabric dans Connexions » : la révocation indique que seul le coffre local est effacé.
  await expect(line.getByRole("status")).toHaveText("Accès retiré du coffre local ; le jeton Microsoft ne peut pas être révoqué ici.");
  await expect(neverCell(line)).toBeVisible();
  await expect(connectButton(line)).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);
  await page.reload();
  await expect(neverCell(rowOf(page, "fab-fr"))).toBeVisible();
  await expect(connectButton(rowOf(page, "fab-fr"))).toBeVisible();
  await expectNoToken(page);

  // Une nouvelle connexion repart de la page d'autorisation, sans rien redemander.
  await authorizeIn(page, () => connectButton(rowOf(page, "fab-fr")).click());
  await expect(connectedCell(rowOf(page, "fab-fr"))).toBeVisible();
});

test("[S-0046-07] « Modifier » puis « Retirer » fab-fr : panneau pré-rempli avec les champs Fabric, base changée et fusionnée ; retrait proposé, fusionné, ligne disparue", async ({ page, request }) => {
  await editThenRemove(page, request);
});
