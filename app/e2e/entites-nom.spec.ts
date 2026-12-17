import { expect, type Locator } from "@playwright/test";
import { API, seriousViolations } from "./demo";
import { isolatedDemo, python, relay, test } from "./isolation";
import { useEntityIds } from "./entites.gestes";
import { cellByColumn } from "./table";

// Plan 0044, point 2, de bout en bout (ADR 0092) : le nom lisible d'une entité affiché dans
// les écrans. Chaque test publie sa copie isolée de Groupe Nordis après avoir donné, dans
// `atlas.yaml`, le nom « Nordis Allemagne » à nordis-de ; nordis-fr et nordis-es restent des
// identifiants seuls. Serveur principal (8799, anna.k, contributrice de nordis-de) pour le
// catalogue, la fiche, l'éditeur, les propositions, la comparaison (DuckDB, ATLAS_COMPARE_DATA)
// et les connexions ; serveur de julien.h (8795, seul référent) pour l'Administration.
// Oracle : docs/plans/0044-entites-nom-et-perimetre.md (point 2, critère 6), ADR 0092, guide de
// style section 6 (nom lisible d'une entité, identifiants stables) et écrans 10.1 à 10.7.

test.describe.configure({ timeout: 60_000 });

const NAME = "Nordis Allemagne";
const JULIEN = "http://127.0.0.1:8795";

/** Retouche du clone : nordis-de reçoit la forme objet `{id, label}`, les autres restent des identifiants. */
function named(label = NAME, entity = "nordis-de") {
  return (work: string) => {
    useEntityIds(work);
    python(`import sys,yaml
from pathlib import Path
p=Path(sys.argv[1])/'atlas.yaml'
d=yaml.safe_load(p.read_text(encoding='utf-8'))
d['entities']=[{'id':e,'label':sys.argv[3]} if e==sys.argv[2] else e for e in d['entities']]
p.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')`, work, entity, label);
  };
}

/** Texte exact, sans espaces de bord. */
const exactly = (text: string) => new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
/** Les libellés des options d'une liste déroulante, dans l'ordre. */
const optionLabels = (select: Locator) => select.locator("option").allInnerTexts().then((all) => all.map((text) => text.trim()));

// --- Catalogue et fiche (10.1, 10.2) ---------------------------------------------------------

test("[S-0044-06] catalogue et fiche : l'aperçu, les déclinaisons de la fiche et le titre de la déclinaison affichent « Nordis Allemagne », les autres entités leur identifiant", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, named());
  await page.goto(`${ws.root}/catalogue`);
  const revenue = page.getByRole("table", { name: "Concepts et KPI" }).getByRole("link", { name: "Revenu net", exact: true });
  await revenue.focus();
  const preview = page.getByRole("complementary", { name: "Revenu net" });
  const variants = preview.locator("dt", { hasText: exactly("Déclinaisons") }).locator("xpath=following-sibling::dd[1]");
  await expect(variants).toContainText(NAME);
  await expect(variants).toContainText("nordis-fr");
  await expect(variants).toContainText("nordis-es");
  await expect(variants).not.toContainText("nordis-de");
  expect(await seriousViolations(page)).toEqual([]);

  await preview.getByRole("link", { name: "Ouvrir la fiche" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Revenu net" })).toBeVisible();
  // Onglet Définition : la carte Déclinaisons nomme nordis-de, lien vers son document.
  const definitionLink = page.getByRole("main").getByRole("link", { name: NAME, exact: true });
  await expect(definitionLink).toBeVisible();
  await expect(definitionLink).toHaveAttribute("href", /revenu-net--nordis-de/);
  await expect(page.getByRole("main").getByRole("link", { name: "nordis-fr", exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByRole("link", { name: "nordis-de", exact: true })).toHaveCount(0);

  // Onglet Déclinaisons : la ligne de nordis-de porte le nom ; nordis-fr et nordis-es leur identifiant.
  await page.getByRole("navigation", { name: "Onglets de la fiche" }).getByRole("button", { name: /Déclinaisons/ }).click();
  const table = page.getByRole("table").filter({ has: page.getByRole("rowheader") }).first();
  await expect(table.getByRole("rowheader")).toHaveCount(3);
  expect((await table.getByRole("rowheader").allTextContents()).map((t) => t.trim()).sort()).toEqual([NAME, "nordis-es", "nordis-fr"]);
  await table.getByRole("rowheader").getByRole("link", { name: NAME, exact: true }).click();

  // Titre de la déclinaison : « Revenu net · Nordis Allemagne ».
  await expect(page).toHaveURL(/fiche\/revenu-net--nordis-de/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(exactly(`Revenu net · ${NAME}`));
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(exactly(`Revenu net · ${NAME}`));
  expect(await seriousViolations(page)).toEqual([]);

  // Sans nom : la déclinaison nordis-fr garde son identifiant dans le titre.
  await page.goto(`${ws.root}/fiche/revenu-net--nordis-fr`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^\s*Revenu net . nordis-fr\s*$/);
  await expect(page.getByRole("heading", { level: 1 })).not.toContainText(NAME);
});

test("[S-0044-06] fiche de la déclinaison nordis-de : la colonne du diff au canonique nomme l'entité, pas son identifiant", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, named());
  await page.goto(`${ws.root}/fiche/revenu-net--nordis-de`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(exactly(`Revenu net · ${NAME}`));
  // « Comparer au canonique » : le diff titre ses deux colonnes « Canonique vN » et « Déclinaison <entité> vN ».
  await page.getByRole("link", { name: "Comparer au canonique" }).click();
  const columns = page.getByRole("main").locator("h3.section-label");
  await expect(columns.filter({ hasText: /^Canonique v\d+$/ })).toHaveCount(1);
  const texts = (await columns.allTextContents()).map((text) => text.trim());
  expect.soft(texts).toContainEqual(expect.stringMatching(new RegExp(`^Déclinaison ${NAME} v\\d+$`)));
  expect.soft(texts.filter((text) => text.includes("nordis-de"))).toEqual([]);
  // Le nom accessible du diff, lu par un lecteur d'écran, nomme lui aussi l'entité.
  const region = page.getByRole("region", { name: /^Diff de / });
  await expect(region).toBeVisible();
  await expect.soft(region).toHaveAccessibleName(new RegExp(NAME));
});

// --- Éditeur (10.3) --------------------------------------------------------------------------

test("[S-0044-06] éditeur : le titre de la déclinaison nordis-de affiche le nom ; l'identifiant revenu-net--nordis-de reste en mono dans l'en-tête du document et dans le YAML", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, named());
  await page.goto(`${ws.root}/fiche/revenu-net--nordis-de`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(exactly(`Revenu net · ${NAME}`));
  await page.getByRole("link", { name: "Proposer une modification" }).click();
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveAccessibleName(new RegExp(`^Revenu net · ${NAME} : v\\d+ · brouillon$`));
  await expect(title).not.toContainText("nordis-de");

  // Propriétés du document : l'identifiant du document en mono, l'entité par son nom.
  const document = page.locator(".props-title").filter({ has: page.getByRole("heading", { level: 2, name: "Document" }) });
  await expect(document.locator(".mono")).toHaveText("revenu-net--nordis-de");
  await expect(page.getByText(/^Déclinaison de revenu-net pour l'entité/)).toHaveText(`Déclinaison de revenu-net pour l'entité ${NAME}.`);
  expect(await seriousViolations(page)).toEqual([]);

  // YAML : les clés restent les identifiants.
  await page.getByRole("button", { name: "Éditer en YAML" }).click();
  const yaml = page.getByRole("main");
  await expect(yaml).toContainText("id: revenu-net--nordis-de");
  await expect(yaml).toContainText("entity: nordis-de");
  await expect(yaml).not.toContainText(NAME);
});

test("[S-0044-06] nouvelle déclinaison : le sélecteur d'entité propose « Nordis Allemagne (nordis-de) », les entités sans nom par leur identifiant ; le brouillon créé porte le nom en titre et la clé en identifiant", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, named());
  await page.goto(`${ws.root}/fiche/marge-brute`);
  await page.getByRole("navigation", { name: "Onglets de la fiche" }).getByRole("button", { name: /Déclinaisons/ }).click();
  await page.getByRole("link", { name: "Créer une déclinaison" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Nouvelle déclinaison de marge-brute" })).toBeVisible();
  const entity = page.getByRole("combobox", { name: /Entité/ });
  await expect(entity.locator("option").first()).toHaveText("Choisir…");
  await expect(entity.getByRole("option", { name: `${NAME} (nordis-de)`, exact: true })).toHaveCount(1);
  expect(await optionLabels(entity)).toEqual(["Choisir…", "nordis-fr", `${NAME} (nordis-de)`, "nordis-es"]);
  expect(await seriousViolations(page)).toEqual([]);

  await entity.selectOption({ label: `${NAME} (nordis-de)` });
  await expect(entity).toHaveValue("nordis-de");
  await page.getByRole("radio", { name: "Surcharge du canonique", exact: true }).check();
  await page.getByRole("textbox", { name: /Justification/ }).fill("Règles allemandes de la marge.");
  await page.getByRole("button", { name: "Créer et ouvrir l'éditeur" }).click();
  const title = page.getByRole("heading", { level: 1 });
  await expect(title).toHaveAccessibleName(new RegExp(`· ${NAME} : v1 · brouillon$`));
  await expect(page.locator(".props-title .mono")).toHaveText("marge-brute--nordis-de");
});

// --- Propositions (10.4) ---------------------------------------------------------------------

test("[S-0044-06] propositions : la file, le filtre Entité et le détail affichent « Nordis Allemagne » ; nordis-fr et nordis-es gardent leur identifiant", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, named());
  await page.goto(`${ws.root}/propositions`);
  const queue = page.getByRole("list", { name: "File des propositions" });
  await expect(queue.getByRole("link")).toHaveCount(5);
  await expect(queue.getByRole("link").filter({ hasText: `Revenu net · ${NAME}` })).toHaveCount(1);
  await expect(queue.getByRole("link").filter({ hasText: "Revenu net · nordis-fr" })).toHaveCount(1);
  await expect(queue.getByRole("link").filter({ hasText: "Revenu net · nordis-es" })).toHaveCount(1);
  await expect(queue).not.toContainText("nordis-de");

  // Filtre Entité : l'option nomme l'entité, sa valeur reste l'identifiant.
  const filter = page.getByRole("combobox", { name: "Entité" });
  const option = filter.getByRole("option", { name: NAME, exact: true });
  await expect(option).toHaveCount(1);
  await expect(option).toHaveAttribute("value", "nordis-de");
  await expect(filter.getByRole("option", { name: "nordis-fr", exact: true })).toHaveCount(1);
  await expect(filter.getByRole("option", { name: "nordis-de", exact: true })).toHaveCount(0);
  await filter.selectOption({ label: NAME });
  await expect(page).toHaveURL(/entity=nordis-de/);
  await expect(queue.getByRole("link")).toHaveCount(1);
  const entry = queue.getByRole("link").filter({ hasText: `Revenu net · ${NAME}` });
  await expect(entry).toHaveAttribute("aria-current", "true");

  // Détail : titre et colonne proposée du diff nommés ; la branche Git reste en mono.
  const detail = page.getByRole("region", { name: "Proposition sélectionnée" });
  await expect(detail.getByRole("heading", { level: 2 })).toHaveText(`Surcharge sur Revenu net — ${NAME}`);
  await expect(detail.locator("h3.section-label").filter({ hasText: new RegExp(`^Déclinaison ${NAME} v\\d+ \\(proposée\\)$`) })).toHaveCount(1);
  await expect(detail.locator("h3.section-label").filter({ hasText: /nordis-de/ })).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);

  await page.reload();
  await expect(filter).toHaveValue("nordis-de");
  await expect(detail.getByRole("heading", { level: 2 })).toHaveText(`Surcharge sur Revenu net — ${NAME}`);
});

// --- Comparaison (10.5) ----------------------------------------------------------------------

test("[S-0044-06] comparaison : les cases du lancement, la matrice, le détail et l'historique affichent le nom ; les valeurs DE de la dimension entite restent intactes", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, named());
  await page.goto(`${ws.root}/comparaison`);
  await expect(page.getByRole("heading", { level: 1, name: "Comparaison" })).toBeVisible();
  const launchRegion = page.getByRole("region", { name: "Lancement" });
  await expect(launchRegion.getByRole("checkbox", { name: new RegExp(NAME) })).toBeChecked();
  await expect(launchRegion.getByRole("checkbox", { name: /nordis-fr/ })).toBeChecked();
  await expect(launchRegion.getByRole("checkbox", { name: /nordis-es/ })).toHaveCount(1);
  await expect(launchRegion.getByRole("checkbox", { name: /nordis-de/ })).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);

  await page.getByRole("button", { name: /Lancer la comparaison|Relancer/ }).click();
  await expect(page.getByRole("button", { name: "Relancer" })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/id=\d+/);

  // Matrice : la colonne de nordis-de porte le nom, les autres leur identifiant.
  const matrix = page.getByRole("table").filter({ hasText: "KPI \\ Déclinaison" });
  const headers = (await matrix.getByRole("columnheader").allTextContents()).map((t) => t.trim());
  expect(headers).toContain(NAME);
  expect(headers).toContain("nordis-fr");
  expect(headers).not.toContain("nordis-de");
  const cell = page.getByRole("link", { name: new RegExp(`^Revenu net × ${NAME} :`) });
  await expect(cell).toBeVisible();
  await expect(page.getByRole("link", { name: /^Revenu net × nordis-de :/ })).toHaveCount(0);

  // Détail de nordis-de : titre, sélecteur et colonne nommés ; la dimension entite garde DE et AT.
  await cell.click();
  await expect(page).toHaveURL(/variant=nordis-de/);
  const detail = page.getByRole("region", { name: new RegExp(`^Détail · Revenu net · ${NAME} · par `) });
  await expect(detail).toBeVisible();
  const variant = page.getByRole("combobox", { name: "Déclinaison" });
  await expect(variant).toHaveValue("nordis-de");
  await expect(variant.locator("option:checked")).toHaveText(NAME);
  const table = detail.getByRole("table");
  await expect(table.getByRole("columnheader", { name: `Déclinaison ${NAME}`, exact: true })).toBeVisible();
  const rows = table.locator("tbody tr");
  await expect(rows.first()).toBeVisible();
  const values = new Set<string>();
  for (const row of await rows.all()) values.add((await (await cellByColumn(row, table, "Entité")).innerText()).trim());
  expect(values).toContain("DE");
  expect([...values].every((value) => /^[A-Z]{2}$/.test(value)), [...values].join(", ")).toBe(true);
  await expect(table.locator("tbody")).not.toContainText(NAME);
  expect(await seriousViolations(page)).toEqual([]);

  // Historique : la synthèse de la dernière comparaison nomme nordis-de.
  const strip = page.getByRole("region", { name: "Dernières comparaisons" });
  await expect(strip).toContainText(new RegExp(`${NAME} \\d`));
  await expect(strip).toContainText(/nordis-fr \d/);
  await expect(strip).not.toContainText("nordis-de");
});

test("[S-0044-06] comparaison : la progression par plateforme et les alertes du lancement nomment nordis-de « Nordis Allemagne »", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, named());
  await page.goto(`${ws.root}/comparaison`);
  const launchRegion = page.getByRole("region", { name: "Lancement" });
  // Alerte « Surcharge hors des points déclarés » de l'aperçu : elle désigne la déclinaison de nordis-de.
  const alert = launchRegion.getByText(/surcharge semantics\.timezone/);
  await expect(alert).toBeVisible();
  await expect.soft(alert).toContainText(NAME);
  await expect.soft(alert).not.toContainText("nordis-de");

  await page.getByRole("button", { name: /Lancer la comparaison|Relancer/ }).click();
  await expect(page.getByRole("button", { name: "Relancer" })).toBeVisible({ timeout: 30_000 });
  // Progression par plateforme (guide 10.5), restée affichée « Terminé » après l'exécution.
  const bars = launchRegion.getByRole("progressbar");
  await expect(bars).toHaveCount(2);
  const names = await bars.evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label") ?? ""));
  expect.soft(names.filter((name) => name.includes(NAME)), names.join(" | ")).toHaveLength(1);
  expect.soft(names.filter((name) => name.includes("nordis-de")), names.join(" | ")).toEqual([]);
  await expect.soft(launchRegion.locator(".progress")).not.toContainText("nordis-de");
});

// --- Connexions (10.6) -----------------------------------------------------------------------

test("[S-0044-06] connexions : la colonne Plateforme affiche « Nordis Allemagne · … » pour snow-de, et le panneau de déclaration propose le nom", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API, named());
  await page.goto(`${ws.root}/connexions`);
  await expect(page.getByRole("heading", { level: 1, name: "Mes connexions" })).toBeVisible();
  const de = page.getByRole("row").filter({ hasText: "FIN_GOLD.PUBLIC" });
  await expect(de.getByRole("cell").first().locator(".connections-sub")).toHaveText(new RegExp(`^${NAME} · \\S`));
  await expect(page.getByRole("row").filter({ hasText: "gold.finance" }).getByRole("cell").first().locator(".connections-sub")).toHaveText(/^nordis-fr · /);
  await expect(page.getByRole("row").filter({ hasText: "VENTAS.GOLD" }).getByRole("cell").first().locator(".connections-sub")).toHaveText(/^nordis-es · /);
  await expect(page.getByRole("table").first()).not.toContainText("nordis-de ·");
  expect(await seriousViolations(page)).toEqual([]);

  // « Modifier » sur snow-de : l'entité du point est sélectionnée sous son nom.
  await de.getByRole("button", { name: "Modifier le point d'accès snow-de" }).click();
  const form = page.getByRole("complementary", { name: "Modifier le point d'accès snow-de" });
  const entity = form.getByRole("combobox", { name: "Entité" });
  await expect(entity).toHaveValue("nordis-de");
  await expect(entity.locator("option:checked")).toHaveText(NAME);
  expect(await optionLabels(entity)).toEqual(["nordis-fr", NAME, "nordis-es", "Groupe"]);
});

// --- Administration (10.7) -------------------------------------------------------------------

test("[S-0044-06] administration : la colonne Entité des membres et le formulaire d'un membre affichent « Nordis Allemagne »", async ({ page, request }) => {
  const ws = await isolatedDemo(request, JULIEN, named());
  await relay(page, JULIEN);
  await page.goto(`${ws.root}/administration`);
  await expect(page.getByRole("heading", { level: 1, name: "Administration — Groupe Nordis" })).toBeVisible();
  const members = page.getByRole("table", { name: "Utilisateurs et rôles" });
  const entityOf = async (name: string) => (await cellByColumn(members.getByRole("row").filter({ hasText: name }), members, "Entité")).innerText();
  expect((await entityOf("Anna K.")).trim()).toBe(NAME);
  expect((await entityOf("Claire M.")).trim()).toBe("nordis-fr");
  expect((await entityOf("Sofia R.")).trim()).toBe("nordis-es");
  expect((await entityOf("Julien H.")).trim()).toBe("Groupe");
  // Section Entités : l'identifiant reste en mono, le nom l'accompagne.
  const item = page.getByRole("region", { name: "Entités" }).getByRole("listitem").filter({ has: page.locator("code", { hasText: /^nordis-de$/ }) });
  await expect(item).toContainText(NAME);
  expect(await seriousViolations(page)).toEqual([]);

  // Formulaire du membre : l'entité d'Anna K. sélectionnée sous son nom.
  await page.getByRole("button", { name: "Modifier Anna K.", exact: true }).click();
  const anna = page.getByRole("group", { name: "Membre Anna K." });
  const entity = anna.getByRole("combobox", { name: "Entité" });
  await expect(entity).toHaveValue("nordis-de");
  await expect(entity.locator("option:checked")).toHaveText(NAME);
  const labels = await optionLabels(entity);
  expect(labels).toContain(NAME);
  expect(labels).toContain("nordis-fr");
  expect(labels).toContain("nordis-es");
  expect(labels).not.toContain("nordis-de");
  await anna.getByRole("button", { name: "Annuler" }).click();

  // « Inviter » : même liste.
  await page.getByRole("button", { name: "Inviter", exact: true }).click();
  const invite = page.getByRole("group", { name: "Nouveau membre" });
  const inviteEntity = invite.getByRole("combobox", { name: "Entité" });
  await expect(inviteEntity.getByRole("option", { name: NAME, exact: true })).toHaveAttribute("value", "nordis-de");
});

test("[S-0044-06] parcours : un nom donné dans l'Administration et fusionné s'affiche aussitôt dans les membres puis dans Connexions", async ({ page, request }) => {
  const ws = await isolatedDemo(request, JULIEN);
  await relay(page, JULIEN);
  await page.goto(`${ws.root}/administration`);
  await expect(page.getByRole("heading", { level: 1, name: "Administration — Groupe Nordis" })).toBeVisible();
  const members = page.getByRole("table", { name: "Utilisateurs et rôles" });
  const sofia = async () => (await (await cellByColumn(members.getByRole("row").filter({ hasText: "Sofia R." }), members, "Entité")).innerText()).trim();
  expect(await sofia()).toBe("nordis-es");

  const entities = page.getByRole("region", { name: "Entités" });
  const item = entities.getByRole("listitem").filter({ has: page.locator("code", { hasText: /^nordis-es$/ }) });
  await item.getByRole("button", { name: "Modifier l'entité nordis-es", exact: true }).click();
  await entities.getByLabel("Nom lisible", { exact: true }).click();
  await page.keyboard.type("Nordis Espagne");
  await entities.getByRole("button", { name: "Appliquer", exact: true }).click();
  await expect(item).toContainText("Nordis Espagne");
  const save = page.getByRole("button", { name: /^Enregistrer et (fusionner|créer la proposition)$/ });
  await save.click();
  await expect(page.getByText(/Paramètres enregistrés : proposition n° \d+ fusionnée sans revue\./)).toBeVisible();
  await expect.poll(sofia).toBe("Nordis Espagne");

  // Ailleurs dans l'espace, sans recharger : la ligne de snow-es nomme l'entité.
  await page.getByRole("navigation", { name: "Navigation de l'espace" }).getByRole("link", { name: /connexions/i }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Mes connexions" })).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "VENTAS.GOLD" }).getByRole("cell").first().locator(".connections-sub")).toHaveText(/^Nordis Espagne · /);
  await page.reload();
  await expect(page.getByRole("row").filter({ hasText: "VENTAS.GOLD" }).getByRole("cell").first().locator(".connections-sub")).toHaveText(/^Nordis Espagne · /);
});

// --- Sans nom --------------------------------------------------------------------------------

test("[S-0044-06] sans nom : nordis-de affiche son identifiant dans le catalogue, la fiche, les propositions, la comparaison et les connexions", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  await page.goto(`${ws.root}/catalogue`);
  await page.getByRole("table", { name: "Concepts et KPI" }).getByRole("link", { name: "Revenu net", exact: true }).focus();
  await expect(page.getByRole("complementary", { name: "Revenu net" })).toContainText("nordis-de");

  await page.goto(`${ws.root}/fiche/revenu-net?tab=declinaisons`);
  await expect(page.getByRole("rowheader").getByRole("link", { name: "nordis-de", exact: true })).toBeVisible();
  await page.goto(`${ws.root}/fiche/revenu-net--nordis-de`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(/^\s*Revenu net . nordis-de\s*$/);

  await page.goto(`${ws.root}/propositions`);
  await expect(page.getByRole("list", { name: "File des propositions" }).getByRole("link").filter({ hasText: "Revenu net · nordis-de" })).toHaveCount(1);
  await expect(page.getByRole("combobox", { name: "Entité" }).getByRole("option", { name: "nordis-de", exact: true })).toHaveAttribute("value", "nordis-de");

  await page.goto(`${ws.root}/comparaison`);
  await expect(page.getByRole("region", { name: "Lancement" }).getByRole("checkbox", { name: /nordis-de/ })).toBeChecked();

  await page.goto(`${ws.root}/connexions`);
  await expect(page.getByRole("row").filter({ hasText: "FIN_GOLD.PUBLIC" }).getByRole("cell").first().locator(".connections-sub")).toHaveText(/^nordis-de · /);
});

test("[S-0044-06] sans nom : la colonne Entité des membres de l'Administration montre nordis-de", async ({ page, request }) => {
  const admin = await isolatedDemo(request, JULIEN);
  await relay(page, JULIEN);
  await page.goto(`${admin.root}/administration`);
  await expect(page.getByRole("heading", { level: 1, name: "Administration — Groupe Nordis" })).toBeVisible();
  const members = page.getByRole("table", { name: "Utilisateurs et rôles" });
  await expect(members.getByRole("row").filter({ hasText: "Anna K." })).toBeVisible();
  expect((await (await cellByColumn(members.getByRole("row").filter({ hasText: "Anna K." }), members, "Entité")).innerText()).trim()).toBe("nordis-de");
});

