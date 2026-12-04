import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { API, seriousViolations } from "./demo";
import { isolatedDemo, test } from "./isolation";
import {
  branches, bottom, errors, identityScenarios, proposalCount, retype, submitButton, yamlView,
} from "./identite-declinaison.shared";

// ADR 0086 (issue #249) : identité d'une déclinaison, à la vérification de l'éditeur et à la
// soumission. S-0086-01 (le geste de l'issue) tourne aussi sous WebKit
// (identite-declinaison.webkit.spec.ts).

for (const [title, run] of identityScenarios()) test(title, run);

const dialogOf = (page: Page) => page.getByRole("dialog", { name: "Soumettre la proposition" });

test("[S-0086-02] nouvelle version d'une déclinaison dont l'entité diverge : si l'app ne l'a pas vu, le serveur refuse la proposition avec « Identifiant et entité ne correspondent pas », sans branche ; corrigée, elle passe", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  const proposalsBefore = await proposalCount(request, ws);
  const branchesBefore = branches(ws);
  // Une app qui ne verrait pas le problème (vérification antérieure au correctif, par exemple) :
  // les réponses de la vérification sont relayées sans les problèmes d'identité. Le serveur
  // reste le dernier contrôle à la soumission.
  await page.route("**/editor/check", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.issues = body.issues.filter((issue: { code: string }) => !["identity_mismatch", "invalid_entity"].includes(issue.code));
    body.submittable = !body.issues.some((issue: { severity: string }) => issue.severity === "error");
    await route.fulfill({ response, json: body });
  });

  await page.goto(`${ws.root}/editeur?from=revenu-net--nordis-de`);
  await expect(page.getByRole("heading", { level: 1, name: /revenu-net · nordis-de : v4 · brouillon/ })).toBeVisible();
  await page.getByRole("button", { name: "Éditer en YAML" }).click();
  await expect(yamlView(page)).toContainText("entity: nordis-de");
  await retype(page, yamlView(page), "entity: nordis-de", 2, "fr");
  await expect(yamlView(page)).toContainText("entity: nordis-fr");
  await page.getByRole("button", { name: "Revenir au canevas" }).click();
  await expect(page.getByRole("button", { name: "Éditer en YAML" })).toBeVisible();

  await submitButton(page).click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/Justification/).fill("Copie de la règle française.");
  const refused = page.waitForResponse((response) => response.url().endsWith("/proposals") && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "Soumettre" }).click();
  const response = await refused;
  expect(response.status()).toBe(422);
  expect(await response.json()).toMatchObject({ detail: { code: "identity_mismatch" } });
  // Le panneau garde l'avis « Hors points déclarés » de la surcharge : l'alerte du refus est la seconde.
  const alert = dialog.getByRole("alert").filter({ hasText: "Identifiant et entité ne correspondent pas" });
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText("Identifiant et entité ne correspondent pas");
  await expect(alert).toContainText("L'identifiant revenu-net--nordis-de ne correspond pas à l'entité nordis-fr : attendu revenu-net--nordis-fr. Corrigez l’identifiant du document ou son entité avant de réessayer.");
  await expect(dialog.getByText("La version de départ a changé")).toHaveCount(0);
  expect(await proposalCount(request, ws)).toBe(proposalsBefore);
  expect(branches(ws)).toBe(branchesBefore);
  expect(await seriousViolations(page)).toEqual([]);

  // La ligne entity corrigée dans la vue YAML, la proposition est créée.
  await dialog.getByRole("button", { name: "Annuler" }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Éditer en YAML" }).click();
  await retype(page, yamlView(page), "entity: nordis-fr", 2, "de");
  await expect(yamlView(page)).toContainText("entity: nordis-de");
  await page.getByRole("button", { name: "Revenir au canevas" }).click();
  await expect(page.getByRole("button", { name: "Éditer en YAML" })).toBeVisible();
  await submitButton(page).click();
  await dialog.getByLabel(/Justification/).fill("Correction de l'entité.");
  await dialog.getByRole("button", { name: "Soumettre" }).click();
  await expect(page.getByRole("heading", { name: /Proposition n° \d+ créée/ })).toBeVisible();
  expect(await proposalCount(request, ws)).toBe(proposalsBefore + 1);
  expect(branches(ws).split("\n").filter((ref) => ref.startsWith("refs/heads/prop/revenu-net-nordis-de-"))).toHaveLength(
    branchesBefore.split("\n").filter((ref) => ref.startsWith("refs/heads/prop/revenu-net-nordis-de-")).length + 1,
  );
});

test("[S-0086-03] une entité absente d'atlas.yaml est signalée dans l'éditeur, bloque la soumission, et le serveur la refuse (invalid_entity) sans branche", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  const proposalsBefore = await proposalCount(request, ws);
  const branchesBefore = branches(ws);

  await page.goto(`${ws.root}/editeur?from=revenu-net--nordis-de`);
  await expect(page.getByRole("heading", { level: 1, name: /revenu-net · nordis-de : v4 · brouillon/ })).toBeVisible();
  await page.getByRole("button", { name: "Éditer en YAML" }).click();
  await retype(page, yamlView(page), "entity: nordis-de", 2, "xx");
  await expect(yamlView(page)).toContainText("entity: nordis-xx");
  await expect(errors(page).filter({ hasText: "L'entité « nordis-xx » n'appartient pas à l'espace." })).toHaveCount(1);
  await expect(errors(page).filter({ hasText: "L'identifiant revenu-net--nordis-de ne correspond pas à l'entité nordis-xx : attendu revenu-net--nordis-xx." })).toHaveCount(1);

  await page.getByRole("button", { name: "Revenir au canevas" }).click();
  await expect(page.getByRole("button", { name: "Éditer en YAML" })).toBeVisible();
  await page.getByRole("button", { name: "Valider le graphe" }).click();
  await expect(errors(page).filter({ hasText: "L'entité « nordis-xx » n'appartient pas à l'espace." })).toHaveCount(1);
  await submitButton(page).click({ force: true });
  await expect(page.getByRole("alert")).toContainText(/Soumission bloquée : \d+ erreurs? à corriger \(onglet Problèmes\)\./);
  await expect(dialogOf(page)).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);

  // À la soumission, une déclinaison cohérente mais sur une entité inconnue est refusée.
  const german = readFileSync(join(ws.work, "variants", "revenu-net", "nordis-de.yaml"), "utf8");
  const unknown = german.replace(/^ {2}id: revenu-net--nordis-de$/m, "  id: revenu-net--nordis-xx").replace(/^entity: nordis-de$/m, "entity: nordis-xx");
  const response = await request.post(`${ws.api}/proposals`, { data: { document_yaml: unknown, justification: "Entité inconnue.", base_version: null } });
  expect(response.status()).toBe(422);
  expect(await response.json()).toMatchObject({ detail: { code: "invalid_entity", message: "L'entité « nordis-xx » n'appartient pas à l'espace." } });
  expect(await proposalCount(request, ws)).toBe(proposalsBefore);
  expect(branches(ws)).toBe(branchesBefore);
});

test("[S-0086-04] l'identifiant changé dans la vue YAML d'un KPI ne correspond plus au document ouvert : erreur bloquante, puis soumission possible une fois rétabli", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  await page.goto(`${ws.root}/editeur?from=revenu-net`);
  await expect(page.getByRole("heading", { level: 1, name: "Revenu net : v5 · brouillon" })).toBeVisible();
  await page.getByRole("button", { name: "Éditer en YAML" }).click();
  await retype(page, yamlView(page), "  id: revenu-net", 0, "-bis");
  await expect(yamlView(page)).toContainText("id: revenu-net-bis");
  const problem = errors(page).filter({ hasText: "L'identifiant revenu-net-bis ne correspond pas au document ouvert revenu-net." });
  await expect(problem).toHaveCount(1);

  await page.getByRole("button", { name: "Revenir au canevas" }).click();
  await expect(page.getByRole("button", { name: "Éditer en YAML" })).toBeVisible();
  await page.getByRole("button", { name: "Valider le graphe" }).click();
  await expect(bottom(page).getByRole("tab", { name: /Problèmes/ })).toHaveAttribute("aria-selected", "true");
  await expect(problem).toHaveCount(1);
  await submitButton(page).click({ force: true });
  await expect(page.getByRole("alert")).toContainText("Soumission bloquée : 1 erreur à corriger (onglet Problèmes).");
  await expect(dialogOf(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Éditer en YAML" }).click();
  await retype(page, yamlView(page), "  id: revenu-net-bis", 4, "");
  await expect(problem).toHaveCount(0);
  await page.getByRole("button", { name: "Revenir au canevas" }).click();
  await expect(page.getByRole("button", { name: "Éditer en YAML" })).toBeVisible();
  await submitButton(page).click();
  await expect(dialogOf(page)).toBeVisible();
});
