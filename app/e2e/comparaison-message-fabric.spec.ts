import { expect, type Locator, type Page } from "@playwright/test";
import { SNOWFLAKE_KEY, SNOWFLAKE_PASSPHRASE, seriousViolations } from "./demo";
import { AUTH_API, isolatedDemo, python, relay, test } from "./isolation";
import { authorizeIn, configure, connectedCell, POINT, rowConnect } from "./connexions-fabric.gestes";
import { rowOf } from "./modifier-point.gestes";

// Issue #284, ADR 0096 : un refus rédigé par Atlas avant tout envoi garde son message dans
// l'historique ; un message brut de moteur reste générique. Tout se joue sur le serveur 8793
// (AUTH_API), sans données locales : la comparaison choisit vraiment un point d'accès et appelle
// son connecteur.
//
// Fabric : le connecteur refuse une table en trois parties qui désigne une autre base que celle du
// point, après l'obtention du jeton (faux Entra, 8788) mais avant toute connexion TDS : aucun
// serveur SQL n'est contacté, le serveur déclaré est fictif. Snowflake : le faux compte (8794)
// exécute le SQL dans une base DuckDB vide ; la table de nordis-es y est absente et le moteur
// répond un message brut qui la nomme. Oracles : l'issue #284 (« Attendu », « Tests »),
// l'ADR 0096, le brief (l'historique ne garde que des agrégats).

const ES_POINT = { ...POINT, id: "fab-es", database: "nordis_es", schema: "finance", entity: "nordis-es", owner: "sofia.r" };
/** La source de la déclinaison, en trois parties, dans la base « gold » (fictive). */
const THREE_PARTS = "gold.finance.fact_facturation";
const TITLE = "Table hors de la base du point d’accès";
/** Le message du connecteur, au modèle de celui que cite l'issue : la table déclarée par la
 * déclinaison, la base du point, la consigne en deux parties, mot pour mot. */
const FABRIC_MESSAGE = `Fabric : la table ${THREE_PARTS} désigne une autre base que nordis_es ; déclarez la source en deux parties (<schéma>.<table>) dans la déclinaison.`;
/** Ce que l'écran affiche d'un `query_failed` enregistré : titre et consigne génériques. */
const GENERIC = "La plateforme a refusé la requête. Vérifiez vos droits sur le schéma et l'entrepôt de ce point d'accès, puis réessayez.";

const launchButton = (page: Page) => page.getByRole("button", { name: /Lancer la comparaison|Relancer/ });
const launchRegion = (page: Page) => page.getByRole("region", { name: "Lancement" });
const detail = (page: Page) => page.getByRole("region", { name: /^Détail · / });
const strip = (page: Page) => page.getByRole("region", { name: "Dernières comparaisons" });
/** Le bandeau d'échec d'une comparaison, dans `scope`. */
const failure = (scope: Locator, id: number) => scope.getByRole("alert").filter({ hasText: `Comparaison n° ${id} ` });

/** Écran Comparaison de Revenu net, nordis-es seule cochée, son aperçu reçu. */
async function onlyEs(page: Page, root: string) {
  const previewed = page.waitForResponse((r) => r.url().endsWith("/comparisons/preview")
    && (JSON.parse(r.request().postData() ?? "{}") as { variants?: string[] }).variants?.join() === "nordis-es");
  await page.goto(`${root}/comparaison`);
  await expect(page.getByRole("heading", { level: 1, name: "Comparaison" })).toBeVisible();
  const es = page.getByRole("checkbox", { name: /nordis-es/ });
  await expect(es).toBeEnabled();
  for (const entity of ["nordis-de", "nordis-fr"]) await page.getByRole("checkbox", { name: new RegExp(entity) }).uncheck();
  await expect(es).toBeChecked();
  await previewed;
  await expect(page.getByText("Connexion requise", { exact: true })).toHaveCount(0);
  await expect(launchButton(page)).not.toHaveAttribute("aria-disabled", "true");
}

/** Clic sur « Lancer la comparaison » ; rend le numéro, une fois « Relancer » revenu. */
async function launch(page: Page): Promise<number> {
  const started = page.waitForResponse((r) => /\/comparisons$/.test(new URL(r.url()).pathname) && r.request().method() === "POST");
  await launchButton(page).click();
  const response = await started;
  expect(response.status(), await response.text()).toBe(202);
  const { id } = (await response.json()) as { id: number };
  await expect(page.getByRole("button", { name: "Relancer" })).toBeVisible({ timeout: 30_000 });
  return id;
}

test.afterEach(async ({ request }) => { await configure(request); });

test("[S-0096-01] Fabric : une source en trois parties dans une autre base ; l'écran nomme la table, la base du point et la consigne, et l'historique le garde", async ({ page, request }) => {
  // Copie isolée de Groupe Nordis : Fabric autorisé, point fab-es (base nordis_es) pour
  // nordis-es, et la source de la déclinaison nordis-es passée sur Fabric, en trois parties.
  const ws = await isolatedDemo(request, AUTH_API, (work) => {
    python(`import json,sys,yaml
from pathlib import Path
root=Path(sys.argv[1])
g=root/'governance.yaml'; d=yaml.safe_load(g.read_text(encoding='utf-8'))
if 'fabric' not in d['allowed_platforms']: d['allowed_platforms'].append('fabric')
g.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')
a=root/'access_points.yaml'; p=yaml.safe_load(a.read_text(encoding='utf-8'))
p['access_points'].append(json.loads(sys.argv[2]))
a.write_text(yaml.safe_dump(p,allow_unicode=True,sort_keys=False),encoding='utf-8')
v=root/'variants/revenu-net/nordis-es.yaml'; d=yaml.safe_load(v.read_text(encoding='utf-8'))
source=d['graph']['nodes'][0]; source['platform']='fabric'; source['table']=sys.argv[3]
v.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False),encoding='utf-8')`, work, JSON.stringify(ES_POINT), THREE_PARTS);
  });
  await relay(page, AUTH_API);

  // Mes connexions : « Se connecter avec Microsoft » sur fab-es, autorisation par le faux Entra.
  await page.goto(`${ws.root}/connexions`);
  const line = rowOf(page, "fab-es");
  await authorizeIn(page, () => rowConnect(line, "fab-es").click());
  await expect(connectedCell(line)).toBeVisible();

  // Comparaison : nordis-es seule, sur Fabric, puis le lancement.
  await onlyEs(page, ws.root);
  await expect(launchRegion(page).getByText(/^Point d[’']accès : fab-es/)).toBeVisible();
  const id = await launch(page);

  // À la fin du lancement : le bandeau de la comparaison, dans le panneau et dans le détail,
  // donne le titre et le message complet du connecteur, jamais le texte générique ni le code.
  for (const scope of [launchRegion(page), detail(page)]) {
    const banner = failure(scope, id);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(TITLE);
    await expect(banner).toContainText(FABRIC_MESSAGE);
    await expect(banner).not.toContainText(/table_outside_database|query_failed|Échec de la requête|La plateforme a refusé la requête/);
  }
  expect(await seriousViolations(page)).toEqual([]);

  // Rechargement, puis l'écran sans comparaison ouverte : « Dernières comparaisons » liste celle-ci,
  // et son lien rouvre le détail relu depuis l'historique, avec le même message.
  await page.reload();
  await page.goto(`${ws.root}/comparaison`);
  const entry = strip(page).getByRole("listitem").filter({ hasText: `n° ${id} · Revenu net` });
  await expect(entry).toBeVisible();
  await expect(entry).toContainText("en échec"); // aucune autre déclinaison ne peut réussir ici (voir le scénario)
  await entry.getByRole("link", { name: `n° ${id} · Revenu net` }).click();
  await expect(page).toHaveURL(new RegExp(`id=${id}`));
  await expect(detail(page)).toContainText(`Comparaison n° ${id}`);
  const stored = failure(detail(page), id);
  await expect(stored).toBeVisible();
  await expect(stored).toContainText(TITLE);
  await expect(stored).toContainText(FABRIC_MESSAGE);
  await expect(stored).not.toContainText(/table_outside_database|query_failed|Échec de la requête|La plateforme a refusé la requête/);
  expect(await seriousViolations(page)).toEqual([]);
  await page.goto("about:blank");
});

test("[S-0096-02] Snowflake : un échec de requête au message brut du moteur reste affiché sous le texte générique", async ({ page, request }) => {
  const ws = await isolatedDemo(request, AUTH_API);
  await relay(page, AUTH_API);

  // Mes connexions : snow-es par paire de clés, sur le faux Snowflake.
  await page.goto(`${ws.root}/connexions`);
  const line = page.getByRole("row").filter({ hasText: "VENTAS.GOLD" });
  await line.getByRole("button", { name: /(Se connecter à|Reconnecter) Snowflake · snow-es/ }).click();
  await line.getByLabel("Identifiant Snowflake").fill("svc_es");
  await line.getByLabel("Fichier de clé privée").fill(SNOWFLAKE_KEY);
  await line.getByLabel("Passphrase (si la clé est chiffrée)").fill(SNOWFLAKE_PASSPHRASE);
  await line.getByRole("button", { name: "Ranger dans le coffre" }).click();
  await expect(line.getByRole("cell", { name: /^Connecté ?· ?paire de clés$/ })).toBeVisible();

  // Le faux exécute le SQL dans une base vide : FINANZAS.PUBLIC.FACTURAS y est absente, et le
  // moteur répond un message brut qui la nomme.
  await onlyEs(page, ws.root);
  const id = await launch(page);
  const raw = /FINANZAS|FACTURAS|Catalog|does not exist|Snowflake a refusé|table_outside_database|query_failed/i;
  for (const scope of [launchRegion(page), detail(page)]) {
    const banner = failure(scope, id);
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(GENERIC);
    await expect(banner).not.toContainText(raw);
    await expect(banner).not.toContainText(TITLE);
  }

  // Relu depuis l'historique après rechargement : toujours le texte générique.
  await page.reload();
  await page.goto(`${ws.root}/comparaison`);
  await strip(page).getByRole("link", { name: `n° ${id} · Revenu net` }).click();
  const stored = failure(detail(page), id);
  await expect(stored).toBeVisible();
  await expect(stored).toContainText(GENERIC);
  await expect(stored).not.toContainText(raw);
  expect(await seriousViolations(page)).toEqual([]);
  await page.goto("about:blank");
});
