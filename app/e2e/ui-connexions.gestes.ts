import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { AUTH_API, git, isolatedDemo, python, relay } from "./isolation";
import { editButton, editPanel } from "./modifier-point.gestes";
import { nav, platforms, saveMerged } from "./ui-administration.gestes";

// Écran 106, gestes partagés entre Chromium (ui-connexions.spec.ts) et WebKit
// (ui-connexions.webkit.spec.ts) : l'aide « autre plateforme » du panneau « Nouveau point
// d'accès ». Oracle : ADR 0020 (`platform-catalog`), guide 10.6 (« Si une plateforme prise en
// charge reste à autoriser, une aide sous la liste renvoie le référent à l'Administration et
// indique aux autres utilisateurs de solliciter un référent »), maquette 10.6.

export const panel = (page: Page) => page.getByRole("complementary", { name: "Nouveau point d'accès" });
export const platformList = (page: Page) => panel(page).getByRole("combobox", { name: /^Plateforme/ });
export const REFERENT_HINT = "Autoriser une autre plateforme dans l'Administration";
export const CONTRIBUTOR_HINT = "Une autre plateforme ? Un référent de l'espace l'autorise dans l'Administration.";
/** L'une ou l'autre aide, où qu'elle soit dans la page. */
export const anyHint = (page: Page) => page.getByText(/Autoriser une autre plateforme|Une autre plateforme \?/);

/** Retouche du clone : la gouvernance n'autorise que `allowed`. */
export function allowOnly(allowed: string[]) {
  return (work: string) => {
    python(`import sys,json,yaml
from pathlib import Path
p=Path(sys.argv[1])/'governance.yaml'
d=yaml.safe_load(p.read_text(encoding='utf-8')); d['allowed_platforms']=json.loads(sys.argv[2])
p.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')`, work, JSON.stringify(allowed));
  };
}

/** Plateformes autorisées sur la branche principale du dépôt distant. */
export function allowedOnMain(remote: string): string[] {
  const text = git(remote, "show", "main:governance.yaml");
  return JSON.parse(python("import sys,json,yaml; print(json.dumps(yaml.safe_load(sys.argv[1])['allowed_platforms']))", text)) as string[];
}

/** Référent (julien.h, 8793), espace qui n'autorise que Databricks : l'aide est un lien, absent
 * en modification ; il mène à l'Administration, où Fabric est coché puis enregistré (fusion
 * sans revue, référent seul) ; de retour dans Connexions, Microsoft Fabric est proposé. */
export async function referentAuthorizesFabric(page: Page, request: APIRequestContext) {
  const ws = await isolatedDemo(request, AUTH_API, allowOnly(["databricks"]));
  await relay(page, AUTH_API);
  await page.goto(`${ws.root}/connexions`);
  await expect(page.getByRole("heading", { level: 1, name: "Mes connexions" })).toBeVisible();
  await expect(platformList(page).getByRole("option")).toHaveText(["Databricks"]);
  const link = panel(page).getByRole("link", { name: REFERENT_HINT, exact: true });
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", `#/w/${ws.id}/administration`);
  await expect(panel(page).getByText(CONTRIBUTOR_HINT)).toHaveCount(0);

  // En modification d'un point existant, pas d'aide : la plateforme y est figée.
  await editButton(page, "dbx-fr").click();
  const edit = editPanel(page, "dbx-fr");
  await expect(edit.getByRole("combobox", { name: /^Plateforme/ })).toBeDisabled();
  await expect(anyHint(page)).toHaveCount(0);
  await edit.getByRole("button", { name: "Annuler" }).click();
  await expect(link).toBeVisible();

  await link.click();
  await expect(page).toHaveURL(new RegExp(`#/w/${ws.id}/administration$`));
  await expect(page.getByRole("heading", { level: 1, name: "Administration — Groupe Nordis" })).toBeVisible();
  await expect(platforms(page)).toBeVisible();
  const fabric = platforms(page).getByRole("checkbox", { name: "Microsoft Fabric" });
  await expect(platforms(page).getByRole("checkbox", { name: "Databricks" })).toBeChecked();
  await expect(fabric).not.toBeChecked();
  await fabric.click();
  await expect(fabric).toBeChecked();
  await saveMerged(page);
  expect(allowedOnMain(ws.remote)).toEqual(["databricks", "fabric"]);

  await nav(page).getByRole("link", { name: "Connexions" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Mes connexions" })).toBeVisible();
  await expect(platformList(page).getByRole("option")).toHaveText(["Databricks", "Microsoft Fabric"]);
  await expect(platformList(page).getByRole("option", { name: "Microsoft Fabric", exact: true })).toBeEnabled();
  // Snowflake et BigQuery restent à autoriser : l'aide demeure.
  await expect(panel(page).getByRole("link", { name: REFERENT_HINT, exact: true })).toBeVisible();
}
