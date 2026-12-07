import { test } from "./isolation";
import { typeAndSaveEntity } from "./entites.gestes";

// Plan 0041 sous WebKit, le moteur de la vue Tauri sous macOS : l'identifiant de l'entité
// tapé au clavier (majuscules puis espace refusés à la frappe, corrigés à la touche
// d'effacement), ajouté avec le badge « Nouvelle », puis fusionné par le référent seul.
// Même geste que entites.spec.ts › `[S-0041-01] [S-0041-04] Chromium`.

// Adhésion à la copie isolée (clone et index) puis fusion : plus de 30 s sur un poste chargé.
test.describe.configure({ timeout: 60_000 });

test("[S-0041-01] [S-0041-04] WebKit : identifiant tapé au clavier, refusé puis corrigé, ajouté et fusionné ; atlas.yaml à l'octet près", async ({ page, request }) => {
  await typeAndSaveEntity(page, request);
});
