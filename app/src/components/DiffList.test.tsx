import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import type { DiffReport } from "../api";
import { DiffList } from "./DiffList";

it("présente une relocalisation dans le diff", () => {
  const report = { differences: [{ kind: "modified", node_ref: { base: "n01", other: "n01" },
    classification: "override_relocation", severity: "warn", message: "Source déplacée.", changes: [] }] } as unknown as DiffReport;
  render(<DiffList report={report} />);
  expect(screen.getByText("Relocalisation : plateforme et table de l’entité")).toBeInTheDocument();
});
