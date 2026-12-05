import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeServer, workspace } from "../test/fakeServer";
import { api } from "../api";
import { Home } from "./Home";
import { RemoveWorkspace } from "./RemoveWorkspace";

afterEach(() => vi.unstubAllGlobals());
const base = { name: "Groupe Nordis", git_remote: "https://example.test/repo", attached: true, unpushed_commits: 0, drafts: [], credentials: ["dbx"], losses: false, busy: false };
const result = { removed: true, git_remote: base.git_remote, revoked: [], revocation_failed: [], folder_left: false };
async function open(preview: object = base, response: object = { json: result }) {
  fakeServer(({ path, method }) => {
    if (path === "/api/workspaces" && method === "GET") return { json: [workspace()] };
    if (path.endsWith("/removal")) return { json: preview };
    if (path === "/api/workspaces/groupe-nordis" && method === "DELETE") return response;
    if (path.includes("/proposals?")) return { json: [] };
  });
  render(<Home notice={null} onDismissNotice={() => {}} />);
  await userEvent.click(await screen.findByRole("button", { name: "Actions de l'espace Groupe Nordis" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Retirer de ce poste" }));
  return await screen.findByRole("dialog", { name: "Retirer « Groupe Nordis » de ce poste ?" });
}

describe("retirer un espace", () => {
  it("retire sans perte et confirme avec les avertissements", async () => {
    const dialog = await open(base, { json: { ...result, revocation_failed: ["dbx"], folder_left: true } });
    const button = await within(dialog).findByRole("button", { name: "Retirer de ce poste" });
    expect(button).toBeEnabled();
    expect(within(dialog).queryByLabelText("Tapez le nom de l'espace pour confirmer")).toBeNull();
    await userEvent.click(button);
    expect(await screen.findByText("Espace « Groupe Nordis » retiré de ce poste.")).toBeInTheDocument();
    expect(screen.getByText(/à révoquer à la main/)).toBeInTheDocument();
    expect(screen.getByText(/dossier est resté/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Groupe Nordis/ })).toBeNull();
  });
  it("annonce les pertes et exige le nom exact", async () => {
    const dialog = await open({ ...base, attached: false, git_remote: null, losses: true, unpushed_commits: 2, drafts: [{ id: "test", label: "Brouillon test" }] });
    expect(await within(dialog).findByText(/Brouillon test/)).toBeInTheDocument();
    expect(within(dialog).getByText(/jamais été rattaché/)).toBeInTheDocument();
    const button = within(dialog).getByRole("button", { name: "Retirer de ce poste" });
    const input = within(dialog).getByLabelText("Tapez le nom de l'espace pour confirmer");
    expect(input).toHaveFocus();
    await userEvent.type(input, "groupe nordis");
    expect(button).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, "Groupe Nordis");
    expect(button).toBeEnabled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("link", { name: /Groupe Nordis/ })).toBeInTheDocument();
  });
  it("refuse le retrait occupé", async () => {
    const dialog = await open({ ...base, busy: true });
    expect(await within(dialog).findByText(/Une synchronisation ou une comparaison/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Retirer de ce poste" })).toBeDisabled();
  });
  it("explique les erreurs du serveur", async () => {
    const dialog = await open(base, { status: 409, json: { detail: { code: "workspace_busy", message: "occupé" } } });
    await userEvent.click(await within(dialog).findByRole("button", { name: "Retirer de ce poste" }));
    expect((await within(dialog).findAllByText("Espace en cours d'utilisation")).length).toBeGreaterThan(0);
    expect(within(dialog).getByRole("button", { name: "Retirer de ce poste" })).toBeDisabled();
  });
  it.each([1, 2])("accorde les pertes pour %i", async (count) => {
    const dialog = await open({ ...base, losses: true, unpushed_commits: count,
      drafts: Array.from({ length: count }, (_, i) => ({ id: String(i), label: `Brouillon ${i}` })) });
    expect(await within(dialog).findByText(count === 1 ? "1 commit non poussé." : "2 commits non poussés.")).toBeInTheDocument();
    expect(within(dialog).getByText(count === 1 ? /1 brouillon non soumis :/ : /2 brouillons non soumis :/)).toBeInTheDocument();
  });
  it("relit l'aperçu occupé puis réactive le retrait et arrête la relecture à la fermeture", async () => {
    vi.useFakeTimers();
    const request = vi.spyOn(api, "removal").mockResolvedValueOnce({ ...base, busy: true }).mockResolvedValue({ ...base, busy: false });
    try {
      const view = render(<RemoveWorkspace workspace={workspace()} onClose={() => {}} onRemoved={() => {}} />);
      await act(async () => {});
      const button = screen.getByRole("button", { name: "Retirer de ce poste" });
      expect(button).toBeDisabled();
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(request).toHaveBeenCalledTimes(2);
      expect(button).toBeEnabled();
      view.unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      request.mockRestore();
      vi.useRealTimers();
    }
  });
  it("arrête la relecture si le dialogue est fermé pendant une opération", async () => {
    vi.useFakeTimers();
    const request = vi.spyOn(api, "removal").mockResolvedValue({ ...base, busy: true });
    try {
      const view = render(<RemoveWorkspace workspace={workspace()} onClose={() => {}} onRemoved={() => {}} />);
      await act(async () => {});
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(request).toHaveBeenCalledTimes(2);
      view.unmount();
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      request.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("erreurs d'aperçu", () => {
  it("explique l'échec et ne permet pas de retirer", async () => {
    fakeServer(({ path, method }) => {
      if (path === "/api/workspaces" && method === "GET") return { json: [workspace()] };
      if (path.endsWith("/removal")) return { status: 422, json: { detail: { code: "confirmation_required", message: "confirmation" } } };
      if (path.includes("/proposals?")) return { json: [] };
    });
    render(<Home notice={null} onDismissNotice={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Actions de l'espace Groupe Nordis" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Retirer de ce poste" }));
    const dialog = screen.getByRole("dialog", { name: "Retirer « Groupe Nordis » de ce poste ?" });
    expect(await within(dialog).findByText("Confirmation nécessaire")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Retirer de ce poste" })).toBeDisabled();
  });
});
