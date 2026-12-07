import { test } from "./isolation";
import { nameAndPerimeterMerged } from "./entites-perimetre.gestes";

// Plan 0044, point 1, sous WebKit, le moteur de la vue Tauri sous macOS : « Modifier » sur
// nordis-de, le nom lisible et le périmètre tapés au clavier (`entite=DE` refusé à la frappe,
// corrigé à la touche d'effacement), appliqués puis fusionnés par le référent seul.
// Même geste que entites-perimetre.spec.ts › `[S-0044-02] Chromium`.

// Adhésion à la copie isolée (clone et index) puis fusion : plus de 30 s sur un poste chargé.
test.describe.configure({ timeout: 60_000 });

test("[S-0044-02] [S-0044-05] WebKit : nom et périmètre tapés au clavier, forme mal formée refusée puis corrigée, fusionnés ; forme objet pour nordis-de seulement", async ({ page, request }) => {
  await nameAndPerimeterMerged(page, request);
});
