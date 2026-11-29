import { expect } from "@playwright/test";
import { seriousViolations } from "./demo";
import { python, test } from "./isolation";
import { authorizeIn, bigQuerySpace, CLIENT, configure, connected, expectNoSecret, openConnections, POINT, redeclare, row, SECRET, secretField, watchSecret } from "./connexions-bigquery.gestes";

// Plan 0037, point 3 : la connexion BigQuery par OAuth Google, avec les gestes de l'utilisateur,
// contre le faux BigQuery (8789). L'oracle est le plan 0037, l'ADR 0079 (secret du client saisi
// une fois, rangé au coffre, réemployé pour le même client, supprimé à la révocation) et le
// guide de style 10.6 (champ masqué, sur le motif de la passphrase Snowflake).

const NAME = "BigQuery · bq-groupe";
const panel = (page: Parameters<typeof row>[0]) => page.getByRole("complementary", { name: "Nouveau point d'accès" });

test.afterEach(async ({ request }) => { await configure(request); });

test("[S-0037-01] secret inconnu : saisie masquée, autorisation chez Google, « Connecté », test réussi ; le secret ne reste nulle part dans la page", async ({ page, request }) => {
  await openConnections(page, request);
  const seen = watchSecret(page, SECRET);
  const line = row(page);
  await expect(line).toContainText("BigQuery");
  await expect(line).toContainText("Groupe · OAuth Google");
  await expect(line.getByRole("cell", { name: "Jamais connecté" })).toBeVisible();
  await expect(secretField(page)).toHaveCount(0); // rien n'est demandé avant « Se connecter »
  expect(await seriousViolations(page)).toEqual([]);

  await line.getByRole("button", { name: `Se connecter à ${NAME}` }).click();
  const field = line.getByLabel("Secret du client OAuth");
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toHaveAttribute("autocomplete", "off");
  await expect(line.getByRole("button", { name: "Se connecter", exact: true })).toBeDisabled(); // secret vide
  expect(await seriousViolations(page)).toEqual([]);

  await field.fill(SECRET);
  const returned = await authorizeIn(page, () => line.getByRole("button", { name: "Se connecter", exact: true }).click());
  expect(returned).not.toContain(SECRET);
  await expect(connected(page)).toBeVisible();
  await expect(secretField(page)).toHaveCount(0);
  await expectNoSecret(page);

  await line.getByRole("button", { name: `Tester ${NAME}` }).click();
  await expect(line.getByText(/^Connexion OK · \d+ ms$/)).toBeVisible();
  expect(await seriousViolations(page)).toEqual([]);

  // Une première demande sans secret (le serveur vérifie la déclaration, puis demande le secret) ;
  // le secret n'est parti qu'une fois, dans le corps de la seconde.
  expect(seen.authorizations).toEqual([{}, { client_secret: SECRET }]);
  expect(seen.leaks).toEqual([]);

  await page.reload();
  await expect(connected(page)).toBeVisible();
  await expect(secretField(page)).toHaveCount(0);
  await expectNoSecret(page);
});

test("[S-0037-02] secret au coffre : « Reconnecter » ouvre l'autorisation sans rien redemander ; après « Révoquer », le secret est redemandé", async ({ page, request }) => {
  // Jeton expiré dès sa délivrance et rafraîchissement refusé : la session tombe, le secret reste au coffre.
  await configure(request, { expires_in: 0, refuse_refresh: true });
  await openConnections(page, request);
  const seen = watchSecret(page, SECRET);
  const line = row(page);
  await line.getByRole("button", { name: `Se connecter à ${NAME}` }).click();
  await secretField(page).fill(SECRET);
  await authorizeIn(page, () => line.getByRole("button", { name: "Se connecter", exact: true }).click());
  await expect(line.getByRole("cell", { name: /Session expirée/ })).toBeVisible();
  await configure(request);

  // ADR 0079 : le secret conservé est réutilisé pour le même hôte et le même client.
  await authorizeIn(page, () => line.getByRole("button", { name: `Reconnecter ${NAME}` }).click());
  await expect(connected(page)).toBeVisible();
  await expect(secretField(page)).toHaveCount(0);
  expect(seen.authorizations).toEqual([{}, { client_secret: SECRET }, {}]);
  await line.getByRole("button", { name: `Tester ${NAME}` }).click();
  await expect(line.getByText(/^Connexion OK · \d+ ms$/)).toBeVisible();

  // ADR 0079 : le secret est supprimé à la révocation, donc saisi de nouveau ensuite.
  await line.getByRole("button", { name: `Révoquer ${NAME}` }).click();
  await expect(line.getByRole("status")).toContainText("Accès révoqué, ici et chez BigQuery.");
  await expect(line.getByRole("cell", { name: "Jamais connecté" })).toBeVisible();
  await page.reload();
  await expect(line.getByRole("cell", { name: "Jamais connecté" })).toBeVisible();
  await line.getByRole("button", { name: `Se connecter à ${NAME}` }).click();
  await expect(secretField(page)).toBeVisible();
  await expect(secretField(page)).toHaveValue("");
  // La demande sans secret a été refusée par le serveur : c'est elle qui rouvre le champ.
  expect(seen.authorizations).toEqual([{}, { client_secret: SECRET }, {}, {}]);
  await secretField(page).fill(SECRET);
  await authorizeIn(page, () => line.getByRole("button", { name: "Se connecter", exact: true }).click());
  await expect(connected(page)).toBeVisible();
  expect(seen.leaks).toEqual([]);
  await expectNoSecret(page);
});

test("[S-0037-03] le référent change le client OAuth : « Reconnecter » redemande le secret avec le message du serveur, puis la nouvelle saisie aboutit", async ({ page, request }) => {
  await configure(request, { expires_in: 0, refuse_refresh: true });
  const ws = await openConnections(page, request);
  const seen = watchSecret(page, SECRET);
  const line = row(page);
  await line.getByRole("button", { name: `Se connecter à ${NAME}` }).click();
  await secretField(page).fill(SECRET);
  await authorizeIn(page, () => line.getByRole("button", { name: "Se connecter", exact: true }).click());
  await expect(line.getByRole("button", { name: `Reconnecter ${NAME}` })).toBeVisible();
  await configure(request);

  // La liste affichée annonce encore le secret connu ; le dépôt déclare désormais un autre client.
  await redeclare(request, ws, [{ ...POINT, oauth_client_id: `autre-${CLIENT}` }]);
  let popups = 0;
  page.on("popup", () => { popups += 1; });
  await line.getByRole("button", { name: `Reconnecter ${NAME}` }).click();
  const field = secretField(page);
  await expect(field).toBeVisible();
  await expect(field).toHaveAccessibleDescription(/Saisir le secret du client OAuth Google\./);
  expect(popups).toBe(0); // le secret de l'ancien client n'a servi à rien
  await expect(line.getByRole("button", { name: "Utiliser un token personnel" })).toHaveCount(0);
  expect(await seriousViolations(page)).toEqual([]);

  await field.fill(SECRET);
  await authorizeIn(page, () => line.getByRole("button", { name: "Se connecter", exact: true }).click());
  await expect(connected(page)).toBeVisible();
  expect(seen.authorizations).toEqual([{}, { client_secret: SECRET }, {}, { client_secret: SECRET }]);
  expect(seen.leaks).toEqual([]);
  await expectNoSecret(page);
});

test("[S-0037-07] secret faux : Google refuse l'échange, la ligne le dit sans afficher le secret, et une nouvelle saisie aboutit", async ({ page, request }) => {
  const WRONG = "mauvais-secret-e2e";
  await openConnections(page, request);
  const line = row(page);
  await line.getByRole("button", { name: `Se connecter à ${NAME}` }).click();
  await secretField(page).fill(WRONG);
  const returned = await authorizeIn(page, () => line.getByRole("button", { name: "Se connecter", exact: true }).click(), /La connexion a échoué/);
  expect(returned).not.toContain(WRONG);
  const alert = line.getByRole("alert");
  await expect(alert).toContainText("Connexion échouée");
  await expect(alert).not.toContainText(WRONG);
  await expect(alert).not.toContainText(/Traceback|"detail"/);
  await expect(line.getByRole("cell", { name: "Jamais connecté" })).toBeVisible();
  // BigQuery ne s'authentifie que par OAuth : pas de repli par token personnel (guide 10.6).
  await expect(line.getByRole("button", { name: "Utiliser un token personnel" })).toHaveCount(0);
  await expectNoSecret(page, WRONG);
  expect(await seriousViolations(page)).toEqual([]);

  // Le secret refusé n'est pas allé au coffre : il est redemandé.
  await line.getByRole("button", { name: `Se connecter à ${NAME}` }).click();
  await expect(secretField(page)).toHaveValue("");
  await secretField(page).fill(SECRET);
  await authorizeIn(page, () => line.getByRole("button", { name: "Se connecter", exact: true }).click());
  await expect(connected(page)).toBeVisible();
  await expect(line.getByRole("alert")).toHaveCount(0);
  await line.getByRole("button", { name: `Tester ${NAME}` }).click();
  await expect(line.getByText(/^Connexion OK · \d+ ms$/)).toBeVisible();
  await expectNoSecret(page, WRONG);
});

const INCOMPLETE = [
  ["oauth_client_id", "bq_sans_client", /Client OAuth absent/],
  ["project", "bq_sans_projet", /« project » est requis pour un point d'accès BigQuery\./],
] as const;
const incomplete = (missing: (typeof INCOMPLETE)[number][0], dataset: string) => {
  const { [missing]: _omitted, ...point } = { ...POINT, id: "bq-incomplet", schema: dataset };
  return point;
};

for (const [missing, dataset, reason] of INCOMPLETE) {
  // La déclaration est vérifiée par le serveur avant toute demande de secret (S-0037-04).
  test(`[S-0037-04] point BigQuery déclaré sans ${missing} : « Se connecter » demande une proposition de correction, sans champ secret ni connexion`, async ({ page, request }) => {
    await openConnections(page, request, [incomplete(missing, dataset)]);
    const seen = watchSecret(page, SECRET);
    let popups = 0;
    page.on("popup", () => { popups += 1; });
    const line = row(page, dataset);
    await line.getByRole("button", { name: "Se connecter à BigQuery · bq-incomplet" }).click();
    await expect(line.getByText("Ce point d’accès doit être complété par une proposition.")).toBeVisible();
    await expect(line.getByRole("alert")).toContainText(reason);
    await expect(secretField(page)).toHaveCount(0);
    await expect(line.getByRole("button", { name: /Se connecter|Reconnecter/ })).toHaveCount(0);
    await expect(line.getByRole("button", { name: "Utiliser un token personnel" })).toHaveCount(0);
    expect(popups).toBe(0);
    expect(seen.authorizations).toEqual([{}]);
    expect(seen.leaks).toEqual([]);
    expect(await seriousViolations(page)).toEqual([]);
  });
}

test("[S-0037-05] panneau : BigQuery sans champ « Hôte », projet invalide refusé, puis projet, jeu de données et client valides ; le secret part vers Google et le point se propose", async ({ page, request }) => {
  await openConnections(page, request);
  const seen = watchSecret(page, SECRET);
  // Le brouillon vise toujours l'API officielle (ADR 0079, points d'entrée fixes) : la page
  // d'autorisation de Google est interrompue ici, aucune requête ne quitte le poste.
  const asked: URL[] = [];
  await page.context().route("https://accounts.google.com/**", async (route) => { asked.push(new URL(route.request().url())); await route.abort(); });

  const form = panel(page);
  await form.getByRole("combobox", { name: /^Plateforme/ }).selectOption({ label: "BigQuery" });
  await form.getByRole("combobox", { name: "Entité" }).selectOption("nordis-fr");
  await expect(form.getByRole("textbox", { name: "Identifiant", exact: true })).toHaveValue("bq-fr");
  await expect(form.getByRole("textbox", { name: "Hôte" })).toHaveCount(0);
  await expect(form.getByRole("textbox", { name: "SQL warehouse" })).toHaveCount(0);
  const project = form.getByRole("textbox", { name: "Projet" });
  const connect = form.getByRole("button", { name: "Se connecter", exact: true });
  const tryIt = form.getByRole("button", { name: "Tester la connexion" });
  const propose = form.getByRole("button", { name: "Proposer le point d'accès" });

  // Projet invalide : refusé à l'écran, rien ne peut partir.
  await project.fill("INVALIDE");
  await form.getByRole("textbox", { name: /^Client OAuth/ }).fill(CLIENT);
  await form.getByLabel("Secret du client OAuth").fill(SECRET);
  await form.getByRole("textbox", { name: "Justification" }).fill("Point d'accès BigQuery de nordis-fr.");
  await expect(form.getByText("De 6 à 30 caractères : minuscules, chiffres et tirets ; commence par une lettre et finit par une lettre ou un chiffre.")).toBeVisible();
  await expect(project).toHaveAccessibleDescription(/De 6 à 30 caractères/);
  for (const button of [connect, tryIt, propose]) await expect(button).toBeDisabled();
  expect(await seriousViolations(page)).toEqual([]);

  await project.fill("nordis-finance");
  await expect(form.getByText(/De 6 à 30 caractères/)).toHaveCount(0);
  await form.getByRole("textbox", { name: "Emplacement" }).fill("EU");
  await form.getByRole("textbox", { name: "Jeu de données" }).fill("finance_fr");
  for (const button of [connect, tryIt, propose]) await expect(button).toBeEnabled();

  // Connexion du brouillon : le secret part dans la demande, le champ se vide, Google reçoit
  // le client déclaré, la portée BigQuery, PKCE et le retour local, jamais le secret.
  const opened = page.waitForEvent("popup");
  await connect.click();
  const popup = await opened;
  await expect(form.getByText("Terminez la connexion dans le navigateur : l'état se met à jour ici.")).toBeVisible();
  await expect(form.getByLabel("Secret du client OAuth")).toHaveValue("");
  await expect(project).toBeDisabled();
  await expect.poll(() => asked.length).toBe(1);
  await popup.close();
  const query = asked[0]!.searchParams;
  expect(asked[0]!.pathname).toBe("/o/oauth2/v2/auth");
  expect(Object.fromEntries(query)).toMatchObject({
    client_id: CLIENT, response_type: "code", redirect_uri: "http://localhost:8020", scope: "https://www.googleapis.com/auth/bigquery",
    access_type: "offline", prompt: "consent", code_challenge_method: "S256",
  });
  expect(asked[0]!.href).not.toContain(SECRET);
  const point = { id: "bq-fr", platform: "bigquery", host: "https://bigquery.googleapis.com", owner: "julien.h", project: "nordis-finance", location: "EU", oauth_client_id: CLIENT, schema: "finance_fr", entity: "nordis-fr" };
  expect(seen.authorizations).toEqual([{ access_point: point, client_secret: SECRET }]);
  await expectNoSecret(page);

  await form.getByRole("button", { name: "Annuler la connexion" }).click();
  await expect(form.getByText(/Terminez la connexion dans le navigateur/)).toHaveCount(0);
  await expect(project).toBeEnabled();
  await expect(form.getByRole("alert")).toHaveCount(0);

  // Sans accès, le test du brouillon dit qu'il faut se connecter (ADR 0044).
  await tryIt.click();
  await expect(form).toContainText("Pas encore connecté");
  await expect(form.getByText(/Connexion OK/)).toHaveCount(0);

  // La déclaration passe par une proposition qui porte les champs BigQuery.
  await propose.click();
  await expect(form.getByText(/^Proposition n° \d+ ouverte\./)).toBeVisible();
  expect(seen.leaks).toEqual([]);
  await expectNoSecret(page);
  await form.getByRole("link", { name: "Voir la proposition" }).click();
  await expect(page.getByRole("heading", { name: /bq-fr/, level: 2 })).toBeVisible();
  await page.context().unrouteAll({ behavior: "ignoreErrors" });
});

test("[S-0037-06] Comparaison : « Connexion requise » sur un point BigQuery, saisie du secret, connexion", async ({ page, request }) => {
  // Les sources de nordis-fr passent sur BigQuery, avec un point d'accès pour l'entité.
  const ws = await bigQuerySpace(page, request, [{ ...POINT, id: "bq-fr", entity: "nordis-fr" }], (work) => {
    python(`import sys
from pathlib import Path
for folder in ('kpis','variants','concepts'):
    for doc in (Path(sys.argv[1])/folder).rglob('*.yaml'):
        text=doc.read_text(encoding='utf-8')
        if 'platform: databricks' in text:
            doc.write_text(text.replace('platform: databricks','platform: bigquery'),encoding='utf-8')`, work);
  });
  const seen = watchSecret(page, SECRET);
  const previewed = page.waitForResponse((r) => r.url().endsWith("/comparisons/preview")
    && (JSON.parse(r.request().postData() ?? "{}") as { variants?: string[] }).variants?.join() === "nordis-fr");
  await page.goto(`${ws.root}/comparaison`);
  await page.getByRole("checkbox", { name: /nordis-es/ }).uncheck();
  await page.getByRole("checkbox", { name: /nordis-de/ }).uncheck();
  await previewed;
  await expect(page.getByText("Connexion requise", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Se connecter à bq-fr" }).click();
  const field = secretField(page);
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toHaveAccessibleDescription(/Saisir le secret du client OAuth Google\./);
  expect(await seriousViolations(page)).toEqual([]);
  await field.fill(SECRET);
  await authorizeIn(page, () => page.getByRole("button", { name: "Se connecter", exact: true }).click());
  await expect(page.getByText("Connexion requise", { exact: true })).toHaveCount(0);
  await expect(secretField(page)).toHaveCount(0);
  expect(seen.authorizations).toEqual([{}, { client_secret: SECRET }]);
  expect(seen.leaks).toEqual([]);
  await expectNoSecret(page);
});
