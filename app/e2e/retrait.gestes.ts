import { expect, type APIRequestContext, type Locator, type Page, type Request } from "@playwright/test";
import { API } from "./demo";
import { git, isolatedDemo, python } from "./isolation";

// Gestes du retrait d'un espace (plan 0039), partagés par retrait.spec.ts (Chromium) et
// retrait.webkit.spec.ts (WebKit, le moteur de la vue Tauri sous macOS).

export const LOSSES = "Pertes lors du retrait";
export const CONFIRM = "Tapez le nom de l'espace pour confirmer";
export const BUSY = "Espace en cours d'utilisation";

/** Copie isolée du dépôt de démonstration, sous un nom propre au test : sa carte est unique. */
export function namedDemo(request: APIRequestContext, name: string, server = API) {
  return isolatedDemo(request, server, (work) => {
    python("import sys,yaml; from pathlib import Path; p=Path(sys.argv[1])/'atlas.yaml'; d=yaml.safe_load(p.read_text()); d['name']=sys.argv[2]; p.write_text(yaml.safe_dump(d,allow_unicode=True,sort_keys=False))", work, name);
  });
}

/** Refs du dépôt distant (dépôt nu local), avec leur commit. */
export const refs = (bare: string) => git(bare, "for-each-ref", "--format=%(refname) %(objectname)");

export const actionsOf = (page: Page, name: string) => page.getByRole("button", { name: `Actions de l'espace ${name}`, exact: true });
export const dialogOf = (page: Page, name: string) => page.getByRole("dialog", { name: `Retirer « ${name} » de ce poste ?` });
export const confirmButton = (dialog: Locator) => dialog.getByRole("button", { name: "Retirer de ce poste", exact: true });
export const doneBanner = (page: Page, name: string) => page.getByRole("status").filter({ hasText: `Espace « ${name} » retiré de ce poste.` });

/** L'état « occupé » de l'aperçu, lu par l'API. */
export async function busy(request: APIRequestContext, api: string): Promise<boolean> {
  return (await (await request.get(`${api}/removal`)).json()).busy;
}

/** L'accueil, rechargé, avec la carte de l'espace `name`.
 *
 * Chaque carte d'un espace rattaché lit ses propositions en attente par un `git fetch`, sous
 * le verrou du clone : tant qu'il dure, le serveur tient l'espace pour occupé, et le dialogue
 * ouvert à ce moment le dit. Avec `api`, on attend que ces lectures soient finies et que
 * l'espace soit libre avant d'ouvrir le menu ; sans, on ne les attend pas. Ce délai est un
 * défaut signalé par `[S-0039-06]` (lecture des propositions par l'accueil). */
export async function home(page: Page, request: APIRequestContext, name: string, api?: string) {
  const pending = new Set<Request>();
  const seen = (sent: Request) => { if (/\/api\/workspaces\/[^/]+\/proposals\?/.test(sent.url())) pending.add(sent); };
  const done = (sent: Request) => { pending.delete(sent); };
  page.on("request", seen);
  page.on("requestfinished", done);
  page.on("requestfailed", done);
  try {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Vos espaces de travail" })).toBeVisible();
    await expect(actionsOf(page, name)).toBeVisible();
    if (api) {
      await expect.poll(() => pending.size, { timeout: 60_000 }).toBe(0);
      await expect.poll(() => busy(request, api), { timeout: 60_000 }).toBe(false);
    }
  } finally {
    page.off("request", seen);
    page.off("requestfinished", done);
    page.off("requestfailed", done);
  }
}

/** Sur l'accueil affiché : « Actions de l'espace <nom> », puis « Retirer de ce poste ». */
export async function openFromHome(page: Page, name: string) {
  const actions = actionsOf(page, name);
  await expect(actions).toHaveAttribute("aria-expanded", "false");
  await actions.click();
  await expect(actions).toHaveAttribute("aria-expanded", "true");
  await expect(page).not.toHaveURL(/#\/w\//); // le bouton n'ouvre pas l'espace
  await expect(page.getByRole("heading", { name: "Vos espaces de travail" })).toBeVisible();
  await page.getByRole("menu").getByRole("menuitem", { name: "Retirer de ce poste" }).click();
  const dialog = dialogOf(page, name);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Chargement de l'aperçu…")).toHaveCount(0);
  return dialog;
}

/** L'accueil rechargé, puis le dialogue de retrait de l'espace `name` (voir `home`). */
export async function openRemoval(page: Page, request: APIRequestContext, name: string, api?: string) {
  await home(page, request, name, api);
  const dialog = await openFromHome(page, name);
  // L'espace est libre (vérifié par l'API) : le dialogue ne doit pas le dire occupé. Deux
  // aperçus simultanés (le double montage de React en développement) se le disputent.
  if (api) await expect(dialog.getByText(BUSY), "aucune synchronisation ni comparaison n'est en cours").toHaveCount(0);
  return dialog;
}
