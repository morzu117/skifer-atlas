import { useEffect, type ComponentProps } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fakeServer, workspace } from "../test/fakeServer";
import App from "../App";
import type { Catalogue as CatalogueComponent } from "./Catalogue";

// Simule une interaction après l'affichage, avant les effets passifs du shell.
vi.mock("./Catalogue", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./Catalogue")>();
  return {
    ...actual,
    Catalogue: (props: ComponentProps<typeof CatalogueComponent>) => {
      useEffect(() => {
        const input = document.querySelector<HTMLInputElement>('input[type="search"]')!;
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "CA net");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }, []);
      return <actual.Catalogue {...props} />;
    },
  };
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("[issue 232] ne reprend pas le focus d'une recherche commencée au chargement", async () => {
  window.history.replaceState(null, "", "#/w/groupe-nordis/catalogue");
  const server = fakeServer(({ path }) => {
    if (path === "/api/workspaces/groupe-nordis") return { json: workspace() };
    if (path.endsWith("/sync/auto")) return { json: { status: "up_to_date" } };
    if (path.includes("/proposals")) return { json: [] };
    if (path.endsWith("/catalog/facets")) return { json: { domain: [], owner: [], status: [], kind: [] } };
    if (path.endsWith("/index")) return { json: { fresh: true } };
    if (path.includes("/catalog")) return { json: [] };
    if (path.endsWith("/editor/drafts")) return { json: [] };
    return undefined;
  });
  vi.useFakeTimers();
  render(<App startup={{ attempts: 1, delayMs: 1 }} />);
  await act(async () => {});
  const input = screen.getByRole("searchbox", { name: "Rechercher dans le catalogue" });
  expect(input).toHaveValue("CA net");
  expect(input).toHaveFocus();
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  expect(window.location.hash).toContain("q=CA+net");
  expect(server.calls.some(({ path }) => path.endsWith("/catalog?q=CA+net"))).toBe(true);
});
