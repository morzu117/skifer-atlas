import { test } from "./isolation";
import { retouchScenarios } from "./justification-preremplie.shared";

// La retouche du texte pré-rempli, au clavier dans la zone de texte, sous WebKit, le moteur de
// Tauri sous macOS (plan 0040, S-0040-04).
for (const [title, run] of retouchScenarios()) test(title, run);
