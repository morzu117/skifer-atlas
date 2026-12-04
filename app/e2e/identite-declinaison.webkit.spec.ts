import { test } from "./isolation";
import { identityScenarios } from "./identite-declinaison.shared";

// Le collage et la frappe dans la vue YAML (CodeMirror) sous WebKit, le moteur de Tauri sous macOS.
for (const [title, run] of identityScenarios()) test(title, run);
