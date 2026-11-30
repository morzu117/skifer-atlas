import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { API, FAKE_DATABRICKS, seriousViolations } from "./demo";
import { AUTH_API, git, isolatedDemo, python, relay, test, trackWorkspace } from "./isolation";
import { openAdmin, platforms, saveMerged } from "./ui-administration.gestes";

// Audit du 30 novembre 2026 : les boutons, liens, cases et boutons radio qu'une mesure
// instrumentée de la suite Chromium montre affichés mais jamais actionnés. Chaque test fait
// le vrai geste (clic) et vérifie le résultat visible que les documents prévoient ; l'oracle
// est cité au-dessus de chaque test et dans docs/tests/scenarios.md (« CTA jamais actionnés »).
// Chaque test travaille sur sa propre copie de Groupe Nordis.

type Ws = Awaited<ReturnType<typeof isolatedDemo>>;

const node = (page: Page, id: string) => page.locator(`[data-node-id="${id}"]`);
const props = (page: Page) => page.getByRole("complementary", { name: "Propriétés" });
const bottom = (page: Page) => page.getByRole("region", { name: "Validation du document" });
const palette = (page: Page) => page.getByRole("complementary", { name: "Palette des nœuds" });
const compilable = (page: Page) => bottom(page).getByText("Compilable Databricks, Snowflake");

/** L'éditeur de Revenu net (v5 en brouillon), ouvert depuis la fiche, en anna.k. */
async function openEditor(page: Page, request: APIRequestContext): Promise<Ws> {
  const ws = await isolatedDemo(request, API);
  await page.goto(`${ws.root}/fiche/revenu-net`);
  await page.getByRole("link", { name: "Proposer une modification" }).click();
  await expect(page.getByRole("heading", { name: "Revenu net : v5 · brouillon" })).toBeVisible();
  return ws;
}

/** Soumet le brouillon ouvert et attend la carte « Proposition n° … créée ». */
async function submit(page: Page, justification: string) {
  await page.getByRole("button", { name: "Soumettre la proposition" }).click();
  const dialog = page.getByRole("dialog", { name: "Soumettre la proposition" });
  await dialog.getByLabel(/Justification/).fill(justification);
  await dialog.getByRole("button", { name: "Soumettre" }).click();
  await expect(page.getByRole("heading", { name: /Proposition n° \d+ créée/ })).toBeVisible();
}

// Oracle : guide de style 10.3 (barre d'outils : « aperçu SQL par plateforme » ; panneau bas :
// onglet « SQL compilé ») et maquette 10.3-editeur-graphe.html (« Aperçu SQL (Databricks) »).
test("[S-CTA-01] éditeur : « Aperçu SQL (Databricks) » ouvre le SQL compilé de la plateforme, et le bouton suit la plateforme choisie", async ({ page, request }) => {
  await openEditor(page, request);
  await expect(compilable(page)).toBeVisible();
  const sqlTab = bottom(page).getByRole("tab", { name: "SQL compilé" });
  await expect(sqlTab).toHaveAttribute("aria-selected", "false");

  await page.getByRole("button", { name: "Aperçu SQL (Databricks)" }).click();
  await expect(sqlTab).toHaveAttribute("aria-selected", "true");
  await expect(bottom(page).getByLabel("SQL databricks")).toContainText("SELECT");

  // L'autre plateforme : le bouton la nomme, et rouvre son SQL depuis un autre onglet.
  await bottom(page).getByRole("radio", { name: "Snowflake" }).check();
  await expect(page.getByRole("button", { name: "Aperçu SQL (Databricks)" })).toHaveCount(0);
  await bottom(page).getByRole("tab", { name: /^Problèmes/ }).click();
  await expect(sqlTab).toHaveAttribute("aria-selected", "false");
  await page.getByRole("button", { name: "Aperçu SQL (Snowflake)" }).click();
  await expect(sqlTab).toHaveAttribute("aria-selected", "true");
  await expect(bottom(page).getByLabel("SQL snowflake")).toContainText("SELECT");
});

// Oracle : guide de style 10.3, champs de l'Union (« ordre des entrées »).
test("[S-CTA-02] éditeur, union : « Monter l'entrée » remonte l'entrée d'un rang, jusque dans le YAML du nœud", async ({ page, request }) => {
  await openEditor(page, request);
  await node(page, "n01").click();
  await palette(page).getByRole("button", { name: "Union", exact: true }).click();
  await props(page).getByRole("tab", { name: "Entrées" }).click();
  await props(page).getByRole("button", { name: "Ajouter une entrée" }).click();
  await props(page).getByRole("combobox", { name: "Entrée 2" }).selectOption("n06");
  await expect(props(page).getByRole("combobox", { name: "Entrée 1" })).toHaveValue("n01");
  await expect(props(page).getByRole("button", { name: "Monter l'entrée n01" })).toBeDisabled();

  await props(page).getByRole("button", { name: "Monter l'entrée n06" }).click();
  await expect(props(page).getByRole("combobox", { name: "Entrée 1" })).toHaveValue("n06");
  await expect(props(page).getByRole("combobox", { name: "Entrée 2" })).toHaveValue("n01");
  await expect(props(page).getByRole("button", { name: "Monter l'entrée n06" })).toBeDisabled();
  await props(page).getByRole("tab", { name: "YAML du nœud" }).click();
  await expect(props(page).getByLabel("YAML de n08")).toContainText(/inputs:\s*\[n06,\s*n01\]/);
});

// Aucun document ne décrit ce bouton : comportement évident du libellé (le message disparaît,
// l'éditeur reste utilisable).
test("[S-CTA-03] éditeur : « Fermer le message » retire l'avis de soumission bloquée, le problème reste listé", async ({ page, request }) => {
  await openEditor(page, request);
  await node(page, "n02").click();
  await props(page).getByRole("tab", { name: "Entrées" }).click();
  await props(page).getByRole("combobox", { name: "Entrée requis", exact: true }).selectOption("");
  const problem = bottom(page).getByRole("listitem").filter({ hasText: "ERREUR" });
  await expect(problem.first()).toBeVisible();
  // aria-disabled : le bouton reste cliquable pour expliquer le blocage, Playwright l'ignore.
  await page.getByRole("button", { name: "Soumettre la proposition" }).click({ force: true });
  const notice = page.getByRole("alert").filter({ hasText: "Soumission bloquée" });
  await expect(notice).toBeVisible();

  await notice.getByRole("button", { name: "Fermer le message" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Fermer le message" })).toHaveCount(0);
  await expect(problem.first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Revenu net : v5 · brouillon" })).toBeVisible();
});

// Oracle : guide de style 10.3 (en-tête : « retour vers la fiche ») et plan 0013, critère 23
// (« les liens vers la proposition et la fiche restent accessibles »).
test("[S-CTA-04] éditeur : après la soumission d'une modification, « Retour à la fiche » ouvre la fiche du KPI", async ({ page, request }) => {
  const ws = await openEditor(page, request);
  await props(page).getByLabel("Description").fill("Description précisée pour l'audit des liens de retour.");
  await expect(compilable(page)).toBeVisible();
  await expect(page.getByText(/Enregistré .* \(local\)/)).toBeVisible();
  await submit(page, "Description de Revenu net précisée.");

  await page.getByRole("link", { name: "Retour à la fiche" }).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${ws.id}/fiche/revenu-net$`));
  await expect(page.getByRole("heading", { level: 1, name: "Revenu net" })).toBeVisible();
});

// Oracle : plan 0013, critère 23, transposé à un document créé (pas encore de fiche : le lien
// dit « Retour au catalogue ») ; guide de style 10.3 pour le retour.
test("[S-CTA-05] éditeur : après la soumission d'un nouveau concept, « Retour au catalogue » ouvre le catalogue", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  await page.goto(`${ws.root}/catalogue`);
  await page.getByRole("link", { name: "Nouveau concept ou KPI" }).click();
  await page.getByRole("radio", { name: "Concept", exact: true }).check();
  await page.getByLabel(/^Libellé/).fill("Visiteur audité");
  await page.getByLabel(/^Domaine/).selectOption("marketing");
  await page.getByRole("button", { name: "Créer et ouvrir l'éditeur" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Visiteur audité : v1 · brouillon" })).toBeVisible();
  // Un concept valide : une entité, sa clé (comme creation.spec.ts, S-0013-31).
  await props(page).getByLabel("Description").fill("Personne qui a ouvert au moins une session sur le site.");
  await props(page).getByRole("button", { name: "Déclarer l'entité" }).click();
  await props(page).getByRole("button", { name: "Ajouter un attribut" }).click();
  await props(page).getByLabel("Nom de l'attribut 1").fill("visiteur_id");
  await props(page).getByLabel("Type de l'attribut 1").selectOption("string");
  await props(page).getByRole("checkbox", { name: "visiteur_id" }).check();
  await expect(bottom(page).getByText("Schéma valide")).toBeVisible();
  await expect(page.getByText(/Enregistré .* \(local\)/)).toBeVisible();
  await submit(page, "Nouveau concept pour l'audit des liens de retour.");

  await expect(page.getByRole("link", { name: "Retour à la fiche" })).toHaveCount(0);
  await page.getByRole("link", { name: "Retour au catalogue" }).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${ws.id}/catalogue$`));
  await expect(page.getByRole("heading", { level: 1, name: "Catalogue" })).toBeVisible();
});

// Oracle : ADR 0056 (réviser une proposition ouverte depuis Atlas) et guide de style 10.3
// (retour depuis l'éditeur) : en mode révision, le retour mène à la proposition révisée.
test("[S-CTA-06] éditeur en révision : le lien « Proposition » ramène à la proposition révisée, sélectionnée", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  // La n° 5 de la démonstration (déclinaison nordis-de) est d'anna.k, le compte de ce serveur.
  await page.goto(`${ws.root}/propositions?n=5&status=open&domain=tous`);
  const selection = page.getByRole("region", { name: "Proposition sélectionnée" });
  await expect(selection).toBeVisible();
  const title = (await selection.getByRole("heading").first().textContent())!.trim();
  await selection.getByRole("link", { name: "Modifier ma proposition" }).click();
  await expect(page).toHaveURL(/\/editeur\?.*proposal=5/);
  await expect(page.getByRole("heading", { level: 1, name: /Révision de la proposition n° 5/ })).toBeVisible();

  await page.getByRole("link", { name: "Proposition", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${ws.id}/propositions\\?.*n=5`));
  await expect(selection).toBeVisible();
  await expect(selection.getByRole("heading").first()).toHaveText(title);
  await expect(selection.getByRole("link", { name: "Modifier ma proposition" })).toBeVisible();
});

// Oracle : ADR 0019, « Diff au canonique sur la fiche » : fermée, la section « Écarts au
// canonique » offre le lien « Comparer au canonique » ; ouverte, elle montre le diff.
test("[S-CTA-07] fiche d'une déclinaison : « Comparer au canonique » ouvre le diff des deux graphes dans la section", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  await page.goto(`${ws.root}/fiche/revenu-net--nordis-de`);
  const section = page.getByRole("region", { name: "Écarts au canonique" });
  await expect(section.getByRole("figure")).toHaveCount(0);

  await section.getByRole("link", { name: "Comparer au canonique" }).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${ws.id}/fiche/revenu-net--nordis-de\\?diff=canonique$`));
  await expect(section.getByRole("link", { name: "Comparer au canonique" })).toHaveCount(0);
  await expect(section.getByRole("figure", { name: /Graphe : Déclinaison nordis-de/ })).toBeVisible();
  await expect(section.getByRole("figure", { name: /Graphe : .*[Cc]anonique/ })).toBeVisible();
  // Retour arrière : la section se referme et offre de nouveau le lien.
  await page.goBack();
  await expect(section.getByRole("link", { name: "Comparer au canonique" })).toBeVisible();
});

// Oracle : plan 0015 (« Détail (clic sur une cellule) : tableau Dimension(s), Canonique,
// Déclinaison, Écart ») et ADR 0019 (la cellule ouverte est un lien `?id=…&variant=…` portant
// `aria-current`). Le sélecteur lui-même n'est décrit nulle part : comportement évident.
test("[S-CTA-08] comparaison : le sélecteur « Déclinaison » du détail change la déclinaison détaillée et la cellule ouverte", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  await page.goto(`${ws.root}/comparaison`);
  await expect(page.getByRole("heading", { level: 1, name: "Comparaison" })).toBeVisible();
  await expect(page.getByText("Surcharge hors des points déclarés").first()).toBeVisible();
  await page.getByRole("button", { name: /Lancer la comparaison|Relancer/ }).click();
  await expect(page.getByRole("button", { name: "Relancer" })).toBeVisible({ timeout: 30_000 });
  const cell = (entity: string) => page.getByRole("link", { name: new RegExp(`^Revenu net × ${entity} :`) });
  const detail = page.getByRole("region", { name: /^Détail · / });
  await cell("nordis-de").click();
  await expect(detail).toHaveAccessibleName(/^Détail · Revenu net · nordis-de · /);
  const choice = detail.getByRole("combobox", { name: "Déclinaison" });
  await expect(choice).toHaveValue("nordis-de");

  await choice.selectOption("nordis-fr");
  await expect(page).toHaveURL(/variant=nordis-fr/);
  await expect(detail).toHaveAccessibleName(/^Détail · Revenu net · nordis-fr · /);
  await expect(detail.getByRole("columnheader", { name: "Déclinaison nordis-fr" })).toBeVisible();
  await expect(detail.getByRole("columnheader", { name: "Déclinaison nordis-de" })).toHaveCount(0);
  await expect(choice).toHaveValue("nordis-fr");
  await expect(cell("nordis-fr")).toHaveAttribute("aria-current", /.+/);
  await expect(cell("nordis-de")).not.toHaveAttribute("aria-current", /.+/);
});

// Oracle : plan 0016 (panneau « Nouveau point d'accès », flux OAuth ouvert dans le navigateur
// système ; « tester, révoquer, reconnecter ») et ADR 0020 (le token du brouillon est rangé au
// coffre sous `<espace>/<identifiant>`).
test("[S-CTA-09] connexions, nouveau point d'accès : « Reconnecter avec OAuth » rouvre l'autorisation et le brouillon reste connecté", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API);
  await relay(page, AUTH_API);
  await page.goto(`${ws.root}/connexions`);
  await expect(page.getByRole("heading", { level: 1, name: "Mes connexions" })).toBeVisible();
  const form = page.getByRole("complementary", { name: "Nouveau point d'accès" });
  await form.getByRole("textbox", { name: "Hôte" }).fill(FAKE_DATABRICKS);
  await form.getByRole("textbox", { name: "SQL warehouse" }).fill("abc123");
  /** Ouvre la page d'autorisation comme le navigateur du système, et la referme une fois réussie. */
  const authorize = async (name: string) => {
    const opened = page.waitForEvent("popup");
    await form.getByRole("button", { name }).click();
    const popup = await opened;
    await expect(popup.getByText(/Connexion réussie/)).toBeVisible();
    await popup.close();
  };
  await authorize("S'authentifier avec OAuth");
  const connected = form.getByText(/^Connecté : le token est rangé dans votre coffre, sous /);
  await expect(connected).toBeVisible();

  const starts: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && new URL(r.url()).pathname.endsWith("/authorize")) starts.push(r.url()); });
  await authorize("Reconnecter avec OAuth");
  expect(starts.length).toBeGreaterThan(0);
  await expect(connected).toBeVisible();
  await expect(form.getByRole("button", { name: "Reconnecter avec OAuth" })).toBeEnabled();
  await expect(form.getByText(/Terminez la connexion dans le navigateur/)).toHaveCount(0);
  await expect(form.getByRole("alert")).toHaveCount(0);
  // Le brouillon reconnecté sert : son test aboutit.
  await form.getByRole("button", { name: "Tester la connexion" }).click();
  await expect(form.getByText(/Connexion OK/)).toBeVisible();
});

// Oracle : plan 0025 (`GitHubConnect.tsx` : code, « Ouvrir GitHub », « Copier le code ») et
// ADR 0029 (device flow : Atlas affiche un code que l'on saisit sur GitHub).
test("[S-CTA-10] connexion GitHub : « Copier le code » met le code affiché dans le presse-papiers et annonce « Code copié »", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API);
  // Seule l'adresse déclarée devient GitHub (comme github.spec.ts) : aucune requête à github.com.
  python(`import os,sys
from skifer_atlas.workspaces import get_workspace,update_workspace
os.environ['ATLAS_DATA_DIR']=sys.argv[1]
w=get_workspace(sys.argv[2])
update_workspace(w.model_copy(update={'git_remote':'https://github.com/nordis/'+sys.argv[2]+'.git'}))`, join(process.env.ATLAS_E2E_DATA!, "auth"), ws.id);
  await relay(page, AUTH_API);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`${ws.root}/connexions`);
  const section = page.getByRole("region", { name: "Dépôt de l'espace" });
  await section.getByRole("button", { name: "Se connecter à GitHub" }).click();
  const device = section.getByRole("group", { name: "Connexion à GitHub" });
  const code = ((await device.locator(".github-code").textContent()) ?? "").trim();
  expect(code).not.toBe("");

  await device.getByRole("button", { name: "Copier le code" }).click();
  await expect(device.getByRole("button", { name: "Code copié" })).toBeVisible();
  await expect(device.getByRole("button", { name: "Copier le code" })).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  await expect(device.getByRole("alert")).toHaveCount(0);
  // Le flux n'est pas laissé en attente derrière le test.
  await device.getByRole("button", { name: "Annuler" }).click();
  await expect(section.getByRole("button", { name: "Se connecter à GitHub" })).toBeEnabled();
});

// Oracle : ADR 0021 (« l'écran propose cinq plateformes […] Databricks, Snowflake, BigQuery,
// Microsoft Fabric, Redshift ») et plan 0017 (plateformes autorisées enregistrées).
test("[S-CTA-11] administration : cocher « Microsoft Fabric » et « Redshift » les autorise, l'enregistrement persiste ; les décocher les retire", async ({ page, request }) => {
  await openAdmin(page, request);
  const fabric = platforms(page).getByRole("checkbox", { name: /Microsoft Fabric/ });
  const redshift = platforms(page).getByRole("checkbox", { name: /Redshift/ });
  await expect(fabric).not.toBeChecked();
  await expect(redshift).not.toBeChecked();
  await fabric.click();
  await redshift.click();
  await expect(fabric).toBeChecked();
  await expect(redshift).toBeChecked();
  await saveMerged(page);
  await page.reload();
  await expect(fabric).toBeChecked();
  await expect(redshift).toBeChecked();
  await expect(platforms(page).getByRole("checkbox", { name: "Databricks" })).toBeChecked();

  await fabric.click();
  await redshift.click();
  await saveMerged(page);
  await page.reload();
  await expect(fabric).not.toBeChecked();
  await expect(redshift).not.toBeChecked();
});

// Oracle : guide de style 10.3, champs du Filtre (« expression ») ; le choix entre colonne et
// opérateur ou expression SQL n'est décrit nulle part ailleurs : comportement évident du libellé.
test("[S-CTA-12] éditeur, filtre : revenir à « Colonne et opérateur » après « Expression SQL » rend les champs colonne, opérateur et retire l'expression du YAML", async ({ page, request }) => {
  await openEditor(page, request);
  await node(page, "n02").click();
  const simple = props(page).getByRole("radio", { name: "Colonne et opérateur" });
  await expect(simple).toBeChecked();
  await props(page).getByRole("radio", { name: "Expression SQL" }).click();
  await props(page).getByRole("textbox", { name: "Expression requis" }).fill("statut = 'auditée'");
  await expect(simple).not.toBeChecked();
  await expect(props(page).getByRole("combobox", { name: /Colonne requis/ })).toHaveCount(0);

  await simple.click();
  await expect(simple).toBeChecked();
  await expect(props(page).getByRole("textbox", { name: "Expression requis" })).toHaveCount(0);
  await props(page).getByRole("combobox", { name: /Colonne requis/ }).selectOption("entite");
  await props(page).getByRole("combobox", { name: /Opérateur/ }).selectOption("equals");
  await props(page).getByRole("textbox", { name: /Valeur/ }).fill("nordis-fr");
  await props(page).getByRole("tab", { name: "YAML du nœud" }).click();
  await expect(props(page).getByLabel("YAML de n02")).toContainText("entite:equals:nordis-fr");
  await expect(props(page).getByLabel("YAML de n02")).not.toContainText("auditée");
});

// Oracle : plan 0013 (« On construit ou modifie un concept, un KPI ou une surcharge ») ; le
// formulaire « Nouveau concept ou KPI » crée un brouillon du type choisi.
test("[S-CTA-13] nouveau document : revenir à « KPI » après « Concept » crée un brouillon de KPI", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  await page.goto(`${ws.root}/catalogue`);
  await page.getByRole("link", { name: "Nouveau concept ou KPI" }).click();
  const kpi = page.getByRole("radio", { name: "KPI", exact: true });
  const concept = page.getByRole("radio", { name: "Concept", exact: true });
  await expect(kpi).toBeChecked();
  await concept.click();
  await expect(kpi).not.toBeChecked();
  await kpi.click();
  await expect(kpi).toBeChecked();
  await expect(concept).not.toBeChecked();
  await page.getByLabel(/^Libellé/).fill("Visites auditées");
  await page.getByLabel(/^Domaine/).selectOption("marketing");
  await page.getByRole("button", { name: "Créer et ouvrir l'éditeur" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Visites auditées : v1 · brouillon" })).toBeVisible();
  // Un KPI : sa sémantique (calendrier) est proposée, et le brouillon enregistré est un KPI.
  await expect(props(page).getByLabel(/^Calendrier/)).toBeVisible();
  const state = await (await request.get(`${ws.api}/editor/documents/visites-auditees`)).json();
  expect(state.draft.document).toMatchObject({ kind: "kpi", label: "Visites auditées" });
});

// Oracle : plan 0013, « Mode surcharge » (le canevas montre le canonique en lecture ; seuls
// les nœuds peuvent être remplacés) et brief 10.2 (déclinaisons : surcharge ou from scratch).
test("[S-CTA-14] nouvelle déclinaison : revenir à « Surcharge du canonique » après « Graphe indépendant » crée une surcharge", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  await page.goto(`${ws.root}/fiche/marge-brute?tab=declinaisons`);
  await page.getByRole("link", { name: "Créer une déclinaison" }).click();
  await expect(page.getByRole("heading", { name: "Nouvelle déclinaison de marge-brute" })).toBeVisible();
  const override = page.getByRole("radio", { name: "Surcharge du canonique", exact: true });
  await expect(override).toBeChecked();
  await expect(page.getByText("Vous remplacerez les nœuds nécessaires du canonique.")).toBeVisible();
  await page.getByRole("radio", { name: "Graphe indépendant" }).click();
  await expect(override).not.toBeChecked();
  await expect(page.getByText("Vous construirez un graphe à partir d'un canevas vide.")).toBeVisible();

  await override.click();
  await expect(override).toBeChecked();
  await expect(page.getByText("Vous remplacerez les nœuds nécessaires du canonique.")).toBeVisible();
  await page.getByRole("combobox", { name: /Entité/ }).selectOption("nordis-fr");
  await page.getByRole("textbox", { name: /Justification/ }).fill("Adapter les règles françaises.");
  await page.getByRole("button", { name: "Créer et ouvrir l'éditeur" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /marge-brute.*nordis-fr.*v1.*brouillon/ })).toBeVisible();
  // Surcharge : le canonique est affiché, la palette n'ajoute rien.
  await expect(page.getByRole("group", { name: /Graphe de/ })).toBeVisible();
  await expect(palette(page).getByRole("button", { name: "Source", exact: true })).toBeDisabled();
});

// Oracle : plan 0034, « Coque (WorkspaceShell) » (bannière « Rattachement interrompu » de tout
// écran ; « pour un référent d'espace hors de l'Administration, le lien "Reprendre le
// rattachement" ») et ADR 0038 (« pour un référent d'espace, un lien vers l'Administration ») ;
// plan 0033 (Administration d'un espace sans dépôt : « Dépôt Git de l'espace », groupe
// « Rattacher un dépôt distant ») ; ADR 0037, complément du 5 novembre 2026 (un `origin` de la
// même adresse est réutilisé : le rattachement se reprend).
test("[S-CTA-15] rattachement interrompu, référent de l'espace : « Reprendre le rattachement » ouvre l'Administration, où le rattachement se termine", async ({ page, request }) => {
  test.setTimeout(120_000);
  const id = `reprise-${crypto.randomUUID().slice(0, 8)}`;
  const root = mkdtempSync(join(tmpdir(), "atlas-reprise-"));
  trackWorkspace(id, root);
  const remote = join(root, "depot.git");
  execFileSync("git", ["init", "--bare", "--quiet", "--initial-branch=main", remote]);
  const api = `${API}/api/workspaces/${id}`;

  // Un espace neuf créé à l'écran (comme reinitialisation.spec.ts) : anna.k en est le référent.
  await page.goto("/#/");
  await page.getByRole("button", { name: "Créer un espace" }).click();
  const creation = page.getByRole("dialog", { name: "Créer un espace" });
  await creation.getByLabel(/^Nom/).fill(`Reprise ${id}`);
  await creation.getByLabel(/^Identifiant/).fill(id);
  await creation.getByLabel("Entités").fill("perrault-fr");
  await creation.getByRole("button", { name: "Créer l'espace" }).click();
  await expect(page).toHaveURL(new RegExp(`#/w/${id}/catalogue$`));
  // Un rattachement interrompu a laissé `origin` dans le clone, sans toucher à la gouvernance :
  // l'espace reste local et son créateur reste référent.
  git(join(process.env.ATLAS_E2E_DATA!, "workspaces", id, "repo"), "remote", "add", "origin", remote);
  // L'indicateur ne s'établit qu'une fois le clone libre (plan 0034 : pendant qu'une opération le
  // tient, ici la synchronisation du catalogue juste ouvert, l'état n'est pas « interrompu »).
  await expect.poll(async () => (await (await request.get(api)).json()).attachment).toBe("interrupted");
  expect(await (await request.get(api)).json()).toMatchObject({ space_referent: true, git_remote: "" });

  // L'espace rouvert, hors de l'Administration : la bannière offre les deux actions.
  await page.goto("/#/");
  await page.goto(`/#/w/${id}/catalogue`);
  const banner = page.getByRole("alert").filter({ hasText: "Le rattachement de cet espace à un dépôt a été interrompu." });
  await expect(banner).toBeVisible();
  await expect(banner.getByRole("button", { name: "Réinitialiser le rattachement" })).toBeVisible();
  const resume = banner.getByRole("link", { name: "Reprendre le rattachement" });
  await expect(resume).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);

  await resume.click();
  await expect(page).toHaveURL(new RegExp(`#/w/${id}/administration$`));
  await expect(page.getByRole("heading", { level: 1, name: `Administration — Reprise ${id}` })).toBeVisible();
  // Sur l'Administration, la bannière reste (tout écran) mais le lien n'a plus lieu d'être.
  await expect(banner).toBeVisible();
  await expect(banner.getByRole("button", { name: "Réinitialiser le rattachement" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Reprendre le rattachement" })).toHaveCount(0);
  const repository = page.getByRole("region", { name: "Dépôt Git de l'espace" });
  await expect(page.getByRole("status").filter({ hasText: "Cet espace n'a pas encore de dépôt distant" })).toBeVisible();
  await expect(repository.getByText("Pas encore de dépôt distant")).toBeVisible();
  const form = repository.getByRole("group", { name: "Rattacher un dépôt distant" });
  await expect(form.getByLabel(/^Adresse du dépôt vide/)).toBeVisible();

  // La reprise aboutit : même adresse que l'`origin` resté, l'espace est publié, la bannière part.
  await form.getByLabel(/^Adresse du dépôt vide/).fill(remote);
  await form.getByRole("button", { name: "Rattacher le dépôt" }).click();
  await expect(repository.getByText(`Dépôt rattaché : l'espace est publié sur ${remote}, sous le compte anna.k.`)).toBeVisible();
  await expect(banner).toHaveCount(0);
  expect(git(remote, "log", "--format=%s", "main")).toBe(`Création de l'espace Reprise ${id}`);
  expect(await (await request.get(api)).json()).toMatchObject({ attachment: null, space_referent: true, git_remote: remote });
});

// Oracle : ADR 0013, « États du serveur » (« une erreur d'API s'affiche dans un bandeau, avec le
// message traduit et une action ») et plan 0010 (« erreur d'API (bandeau avec le message et
// l'action) »). Sans barre latérale, l'éditeur offre en plus le retour à l'accueil.
test("[S-CTA-16] éditeur, espace illisible : le bandeau d'erreur offre « Réessayer », qui recharge l'éditeur, et « Retour à l'accueil », qui ouvre l'accueil", async ({ page, request }) => {
  const ws = await isolatedDemo(request, API);
  // La lecture de l'espace (elle seule) est refusée, avec un code que l'écran sait traduire.
  let reads = 0;
  const reading = (url: URL) => url.pathname === `/api/workspaces/${ws.id}`;
  const refuse = () => page.route(reading, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    reads += 1;
    await route.fulfill({ status: 503, json: { detail: { code: "index_busy", message: "index occupé" } } });
  });
  await refuse();
  await page.goto(`${ws.root}/editeur?from=revenu-net`);
  const banner = page.getByRole("alert").filter({ hasText: "Base de l'espace occupée" });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("Un autre processus Atlas (la ligne de commande, par exemple) utilise la base de cet espace. Réessayez quand il aura fini.");
  await expect(banner).not.toContainText("index occupé");
  const retry = banner.getByRole("button", { name: "Réessayer" });
  const home = banner.getByRole("link", { name: "Retour à l'accueil" });
  await expect(retry).toBeVisible();
  await expect(home).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);

  // « Réessayer » relit l'espace : encore refusé, le bandeau revient ; rétabli, l'éditeur s'ouvre.
  const before = reads;
  await retry.click();
  await expect.poll(() => reads).toBe(before + 1);
  await expect(banner).toBeVisible();
  await page.unroute(reading);
  await retry.click();
  await expect(page.getByRole("heading", { level: 1, name: "Revenu net : v5 · brouillon" })).toBeVisible();
  await expect(banner).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Retour à l'accueil" })).toHaveCount(0);

  // De nouveau illisible à l'ouverture directe : « Retour à l'accueil » sort de l'éditeur.
  await refuse();
  await page.reload();
  await expect(banner).toBeVisible();
  await home.click();
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.getByRole("heading", { name: "Vos espaces de travail" })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "Base de l'espace occupée" })).toHaveCount(0);
});
