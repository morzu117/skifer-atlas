import { test } from "./isolation";
import { moveLastMemberThenRemove, removeAndCancelByKeyboard } from "./retirer-entite.gestes";

// Plan 0045 sous WebKit, le moteur de la vue Tauri sous macOS : nordis-it, inutilisée, marquée
// « Retirée » au clavier (focus sur « Retirer l'entité nordis-it », Entrée), rétablie par
// « Annuler » au clavier, puis de nouveau marquée et fusionnée par le référent seul ; et
// l'entité du dernier membre changée au clavier dans la liste « Entité » (critère 4).
// Mêmes gestes que retirer-entite.spec.ts › `[S-0045-01] Chromium` et
// `[S-0045-04] Chromium` (retirer-entite.gestes.ts).

// Adhésion à la copie isolée (clone et index) puis fusion : plus de 30 s sur un poste chargé.
test.describe.configure({ timeout: 60_000 });

test("[S-0045-01] WebKit : « Retirer » et « Annuler » au clavier, puis retrait fusionné ; atlas.yaml à l'octet près", async ({ page, request }) => {
  await removeAndCancelByKeyboard(page, request);
});

test("[S-0045-04] WebKit : le dernier membre de nordis-it passe au clavier sur nordis-fr ; « Retirer » se réactive aussitôt, et le retrait aboutit dans le même enregistrement", async ({ page, request }) => {
  await moveLastMemberThenRemove(page, request);
});
