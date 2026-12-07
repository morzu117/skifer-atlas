import { describe, expect, it } from "vitest";
import { draftJustification } from "./draftJustification";

describe("draftJustification", () => {
  it("assemble les surcharges dans l'ordre avec ou sans libellé", () => {
    expect(draftJustification({ kind: "variant", justification: "Règle locale.", overrides: [
      { node: "n03", replace: { label: "Taxes" }, justification: "TVA à 15 %." },
      { node: "n04", replace: {}, justification: "Mois civil." },
    ] })).toBe("Règle locale.\n\n- n03 · Taxes — TVA à 15 %.\n- n04 — Mois civil.");
  });
  it("traite une déclinaison from scratch", () => {
    expect(draftJustification({ kind: "variant", mode: "from_scratch", justification: "Règle locale." })).toBe("Règle locale.");
  });
  it("omet les justifications vides et répétées", () => {
    expect(draftJustification({ kind: "variant", justification: "Même texte", overrides: [
      { node: "n1", justification: "Même texte" }, { node: "n2", justification: " " },
      { node: "n3" }, { node: "n4", justification: "Autre" }, { node: "n5", justification: "Autre" },
    ] })).toBe("Même texte\n\n- n4 — Autre");
    expect(draftJustification({ kind: "variant", overrides: [{ node: "n1", justification: "Seule" }] })).toBe("- n1 — Seule");
  });
  it("ignore les autres documents et les données illisibles", () => {
    for (const doc of [null, "variant", [], { kind: "kpi", justification: "x" }, { kind: "concept" }, { kind: "variant", overrides: [null, {}, 5] }]) expect(draftJustification(doc)).toBe("");
  });
});
