import { test } from "./isolation";
import { editorScenarios } from "./relocalisation.shared";

// ADR 0097 sous WebKit, le moteur de la vue Tauri sous macOS (plan 0026) : sélection sur le
// canevas, « Remplacer ce nœud » et saisie dans le formulaire de la source. Mêmes gestes que
// relocalisation.spec.ts (relocalisation.shared.ts), sur une copie isolée de Groupe Nordis.
test.describe.configure({ timeout: 90_000 });

for (const [title, run] of editorScenarios()) test(title, run);
