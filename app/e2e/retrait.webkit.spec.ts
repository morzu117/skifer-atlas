import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { API, seriousViolations } from "./demo";
import { git, test } from "./isolation";
import { actionsOf, BUSY, CONFIRM, confirmButton, doneBanner, LOSSES, namedDemo, openRemoval, refs } from "./retrait.gestes";

// Plan 0039 sous WebKit, le moteur de la vue Tauri sous macOS : le menu « … » de la carte
// et la saisie du nom de l'espace au clavier, jusqu'au retrait. L'oracle :
// docs/plans/0039-retirer-un-espace-de-ce-poste.md (critères 1 et 2) et la maquette 10.0.

const DATA = process.env.ATLAS_E2E_DATA!;

test("[S-0039-01] [S-0039-02] WebKit : le menu de la carte ouvre le dialogue sans ouvrir l'espace ; avec un commit non poussé, le nom tapé au clavier active le retrait", async ({ page, request }) => {
  const name = `Retrait WebKit ${crypto.randomUUID().slice(0, 8)}`;
  const ws = await namedDemo(request, name);
  const before = refs(ws.remote);
  const repo = join(DATA, "workspaces", ws.id, "repo");
  git(repo, "update-ref", "refs/heads/main", git(repo, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Travail local"));

  const dialog = await openRemoval(page, request, name, ws.api);
  await expect(dialog.getByRole("alert").filter({ hasText: LOSSES })).toContainText(/1 commits? non poussés?/);
  await expect(dialog.getByText(BUSY)).toHaveCount(0);
  const field = dialog.getByLabel(CONFIRM);
  await expect(confirmButton(dialog)).toBeDisabled();
  expect(await seriousViolations(page)).toEqual([]);

  await field.click();
  await page.keyboard.type(name.slice(0, -1));
  await expect(confirmButton(dialog)).toBeDisabled();
  await page.keyboard.type(name.slice(-1));
  await expect(confirmButton(dialog)).toBeEnabled();
  await page.keyboard.type(" ");
  await expect(confirmButton(dialog)).toBeDisabled();
  await page.keyboard.press("Backspace");
  await expect(field).toHaveValue(name);
  await expect(confirmButton(dialog)).toBeEnabled();
  await confirmButton(dialog).click();

  await expect(dialog).toHaveCount(0);
  await expect(actionsOf(page, name)).toHaveCount(0);
  await expect(doneBanner(page, name)).toContainText(ws.remote);
  expect(await seriousViolations(page)).toEqual([]);
  const listed = (await (await request.get(`${API}/api/workspaces`)).json()) as { id: string }[];
  expect(listed.map((space) => space.id)).not.toContain(ws.id);
  expect(readFileSync(join(DATA, "workspaces.yaml"), "utf8")).not.toContain(`id: ${ws.id}`);
  expect(existsSync(join(DATA, "workspaces", ws.id))).toBe(false);
  expect(refs(ws.remote)).toBe(before);
});
