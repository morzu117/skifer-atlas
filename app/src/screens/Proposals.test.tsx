import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DiffReport, GraphLayout, GraphNode, ProposalDetail, ProposalGraphs, ProposalItem, ProposalQueue } from "../api";
import { useRoute } from "../router";
import { fakeServer, workspace } from "../test/fakeServer";
import { mockReactFlow } from "../test/reactFlow";
import { diffMarks } from "../components/DiffColumns";
import { Proposals, PROPOSALS_CHANGED } from "./Proposals";

const API = "/api/workspaces/groupe-nordis/proposals";

function item(id: number, overrides: Partial<ProposalItem> = {}): ProposalItem {
  return {
    id,
    title: "Revenu net — nordis-de v4",
    branch: `atlas/revenu-net--nordis-de/v4-${id}`,
    author: "anna.k",
    state: "open",
    created_at: "2026-10-30T08:00:00+01:00",
    document_id: "revenu-net--nordis-de",
    document_label: "Revenu net",
    document_kind: "variant",
    kpi_id: "revenu-net",
    entity: "nordis-de",
    nature: "undeclared",
    domain: "finance",
    base_version: 3,
    version: 4,
    approvals: { obtained: 0, required: 2 },
    approvers: [],
    changes_requested_by: [],
    ready_to_merge: false,
    mention: "Validation canonique exigée",
    explanation: "0 validation(s) sur 2.",
    ...overrides,
  };
}

const DE = item(5);
const SERVICE = item(2, {
  title: "Taux de service v3",
  author: "julien.h",
  document_id: "taux-de-service",
  document_label: "Taux de service",
  document_kind: "kpi",
  kpi_id: null,
  entity: null,
  nature: "new_version",
  domain: "supply",
  base_version: 2,
  version: 3,
  approvals: { obtained: 1, required: 1 },
  ready_to_merge: true,
  mention: null,
  explanation: "Prête à fusionner.",
});
const CANONICAL = item(3, {
  title: "Revenu net v5",
  author: "julien.h",
  document_id: "revenu-net",
  document_kind: "kpi",
  kpi_id: null,
  entity: null,
  nature: "new_version",
  base_version: 4,
  version: 5,
  approvals: { obtained: 1, required: 2 },
  mention: null,
  explanation: "1 validation(s) sur 2.",
});

const QUEUE: ProposalQueue = {
  account: "claire.m",
  role: "referent",
  review_domains: ["finance"],
  domains: [
    { id: "finance", label: "Finance" },
    { id: "supply", label: "Supply" },
  ],
  entities: ["nordis-de", "nordis-es", "nordis-fr"],
  members: { "anna.k": "Anna K.", "claire.m": "Claire M.", "julien.h": "Julien H." },
  items: [DE, CANONICAL, SERVICE],
};

const VIEWER: ProposalDetail["viewer"] = {
  account: "claire.m",
  can_review: true,
  review_reason: null,
  can_merge: false,
  merge_reason: "0 validation(s) sur 2.",
};

function detail(of: ProposalItem, overrides: Partial<ProposalDetail> = {}): ProposalDetail {
  return {
    ...of,
    justification: "En Allemagne, une commande expédiée est comptabilisée comme revenu.",
    reviews: [],
    comments: [{ account: "claire.m", body: "FR a la même demande.", created_at: "2026-10-30T09:00:00+01:00" }],
    viewer: VIEWER,
    ...overrides,
  };
}

function node(id: string, layer: number, overrides: Partial<GraphNode> = {}): GraphNode {
  return {
    id,
    type: "filter",
    type_label: "Filtre",
    family: "rows",
    title: `titre ${id}`,
    detail: `détail ${id}`,
    variation: false,
    output: false,
    layer,
    rank: 0,
    ...overrides,
  };
}

const LAYOUT: GraphLayout = {
  output: "n03",
  nodes: [node("n01", 0, { family: "source" }), node("n02", 1), node("n03", 2, { variation: true, output: true })],
  edges: [
    { id: "n01-n02", source: "n01", target: "n02", side: null },
    { id: "n02-n03", source: "n02", target: "n03", side: null },
  ],
  overrides: [],
};

const REPORT: DiffReport = {
  identical: false,
  relation: "override",
  base: { id: "revenu-net", version: 4, fingerprint: "a" },
  other: { id: "revenu-net--nordis-de", version: 4, fingerprint: "b" },
  differences: [
    {
      kind: "modified",
      node_ref: { base: "n02", other: "n02" },
      node_type: "filter",
      changes: [{ field: "condition", before: "statut:eq:validée", after: "statut:in:validée,expédiée" }],
      classification: "override_undeclared",
      severity: "critical",
      message: "Filtre : surcharge hors des points déclarés.",
    },
    {
      kind: "modified",
      node_ref: { base: "n03", other: "n03" },
      node_type: "compute",
      changes: [{ field: "label", before: "déduction des taxes", after: "déduction des taxes (MwSt DE 19 %)" }],
      classification: "override_declared",
      severity: "warn",
      message: "Calcul : surcharge sur un point déclaré.",
    },
    {
      kind: "modified",
      node_ref: null,
      node_type: "semantics",
      changes: [{ field: "timezone", before: "Europe/Paris", after: "Europe/Berlin" }],
      classification: "override_undeclared",
      severity: "critical",
      message: "Fuseau horaire : Europe/Paris → Europe/Berlin.",
    },
  ],
  summary: { by_classification: {}, by_severity: { info: 0, warn: 1, critical: 2 } },
};

const GRAPHS: ProposalGraphs = {
  base: { ...LAYOUT, label: "Canonique v4" },
  proposed: { ...LAYOUT, label: "Déclinaison nordis-de v4 (proposée)", overrides: ["n02", "n03"] },
  report: REPORT,
  undeclared: [
    { node: "n02", label: "Factures validées" },
    { node: "semantics.timezone", label: null },
  ],
  recurring: [{ node: "n02", label: "Factures validées", entities: ["nordis-de", "nordis-fr"] }],
};

type Overrides = {
  queue?: ProposalQueue;
  detail?: (n: number, call: number) => ProposalDetail;
  merge?: { status: number; json: unknown };
};

function proposalServer({ queue = QUEUE, detail: detailOf, merge }: Overrides = {}) {
  const items = () => queue.items;
  let reads = 0;
  return fakeServer(({ method, path }) => {
    if (path.startsWith(`${API}/queue`)) return { json: queue };
    const match = path.match(new RegExp(`^${API}/(\\d+)(/graphs|/reviews|/comments|/merge)?$`));
    if (!match) return undefined;
    const number = Number(match[1]);
    const found = items().find((i) => i.id === number)!;
    if (match[2] === "/graphs") return { json: number === 5 ? GRAPHS : { ...GRAPHS, undeclared: [], recurring: [] } };
    if (match[2] === "/reviews" && method === "POST") return { json: found };
    if (match[2] === "/comments" && method === "POST") return { json: { account: "claire.m", body: "ok", created_at: "" } };
    if (match[2] === "/merge" && method === "POST" && merge) return merge;
    if (match[2] === "/merge" && method === "POST") return { json: { id: number, commit: "abc", tag: "t", version: found.version } };
    return { json: detailOf ? detailOf(number, reads++) : detail(found) };
  });
}

function Harness({ onMerged, named = false }: { onMerged?: () => void; named?: boolean } = {}) {
  const route = useRoute();
  const heading = useRef<HTMLHeadingElement>(null);
  if (route.name !== "workspace") return null;
  return <Proposals ws={workspace(named ? { entity_labels: { "nordis-de": "Nordis Allemagne" } } : {})} params={route.params} heading={heading} onMerged={onMerged} />;
}

const queueList = () => screen.findByRole("list", { name: "File des propositions" });
const selection = () => screen.getByRole("region", { name: "Proposition sélectionnée" });

beforeEach(() => {
  mockReactFlow();
  window.location.hash = "#/w/groupe-nordis/propositions";
});
afterEach(() => vi.unstubAllGlobals());

describe("propositions", () => {
  it("indique les fichiers d'une proposition de gouvernance", async () => {
    proposalServer({ detail: (n) => detail(QUEUE.items.find((item) => item.id === n)!, { block: { paths: ["governance.yaml", "atlas.yaml"] } }) });
    render(<Harness />);
    expect(await screen.findByText("Fichiers modifiés : governance.yaml, atlas.yaml")).toBeInTheDocument();
  });

  it("file : badges, compteurs et « Mes domaines » par défaut (critères 1 et 2)", async () => {
    proposalServer();
    render(<Harness />);
    const list = await queueList();
    expect(within(list).getAllByRole("link")).toHaveLength(2); // Supply masqué : claire.m valide Finance
    const de = within(list).getAllByRole("link")[0];
    expect(within(de).getByText("Revenu net · nordis-de")).toBeInTheDocument();
    expect(within(de).getByText("Hors points déclarés")).toHaveClass("badge-warn-solid");
    expect(within(de).getByText("Validations : 0 / 2 (canonique requis)")).toBeInTheDocument();
    expect(de).toHaveAttribute("aria-current", "true");
    expect(within(list).getByText("Revenu net · canonique v5")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Domaine" })).toHaveValue("mes-domaines");

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Domaine" }), "tous");
    const all = await queueList();
    await waitFor(() => expect(within(all).getAllByRole("link")).toHaveLength(3));
    expect(within(all).getByText("Validations : 1 / 1 · prête à fusionner")).toBeInTheDocument();
    expect(window.location.hash).toContain("domain=tous");
  });

  it("combine KPI et auteur, et conserve les choix dans l’adresse", async () => {
    proposalServer();
    render(<Harness />);
    await queueList();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Domaine" }), "tous");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "KPI" }), "revenu-net");
    expect(within(await queueList()).getAllByRole("link")).toHaveLength(2);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Auteur" }), "julien.h");
    expect(within(await queueList()).getAllByRole("link")).toHaveLength(1);
    expect(window.location.hash).toContain("kpi=revenu-net");
    expect(window.location.hash).toContain("author=julien.h");
    expect(within(await queueList()).getByText("Revenu net · canonique v5")).toBeInTheDocument();
  });

  it("filtre d'entité : le canonique seul", async () => {
    window.location.hash = "#/w/groupe-nordis/propositions?domain=tous&entity=canonique";
    proposalServer();
    render(<Harness />);
    const list = await queueList();
    expect(within(list).getAllByRole("link").map((l) => l.querySelector(".queue-item-title")?.textContent)).toEqual([
      "Revenu net · canonique v5",
      "Taux de service · canonique v3",
    ]);
  });

  it("retombe sur tous les domaines si le compte ne valide plus aucun domaine", async () => {
    window.location.hash = "#/w/groupe-nordis/propositions?domain=mes-domaines";
    proposalServer({ queue: { ...QUEUE, review_domains: [] } });
    render(<Harness />);
    expect(within(await queueList()).getAllByRole("link")).toHaveLength(3);
    expect(screen.getByRole("combobox", { name: "Domaine" })).toHaveValue("tous");
  });

  it("affiche le libellé serveur même si le titre de la PR est édité", async () => {
    const edited = item(5, { title: "Titre libre — sans convention" });
    proposalServer({ queue: { ...QUEUE, items: [edited] } });
    render(<Harness />);
    expect(within(await queueList()).getByText("Revenu net · nordis-de")).toBeInTheDocument();
  });

  it("détail de la surcharge DE : bandeau, verdicts des nœuds, liste des écarts (critères 3 et 7)", async () => {
    proposalServer();
    render(<Harness />);
    expect(await screen.findByRole("heading", { level: 2, name: "Surcharge sur Revenu net — nordis-de" })).toBeInTheDocument();
    const banner = await screen.findByText("Surcharge hors des points de variation déclarés");
    const text = banner.closest(".banner")!.textContent!;
    expect(text).toContain("« Factures validées » (n02), « semantics.timezone »");
    expect(text).toContain("(2 validateurs)");
    expect(text).toContain("nordis-de et nordis-fr surchargent tous n02");

    const proposed = await screen.findByRole("figure", { name: "Graphe : Déclinaison nordis-de v4 (proposée)" });
    await waitFor(() => expect(proposed.querySelectorAll(".graph-card")).toHaveLength(3));
    const card = (figure: HTMLElement, label: string) =>
      [...figure.querySelectorAll(".graph-card")].find((c) => c.textContent!.includes(label))!;
    expect(card(proposed, "titre n02")).toHaveClass("mark-modified");
    expect(card(proposed, "titre n02").querySelector(".graph-card-note")).toHaveTextContent("Divergence critique");
    expect(card(proposed, "titre n03")).toHaveClass("mark-overridden");
    expect(card(proposed, "titre n03").querySelector(".graph-card-note")).toHaveTextContent("Normal");
    const base = screen.getByRole("figure", { name: "Graphe : Canonique v4" });
    await waitFor(() => expect(base.querySelectorAll(".graph-card")).toHaveLength(3));
    expect(base.querySelectorAll("[class*='mark-']")).toHaveLength(0); // la référence n'est pas marquée

    // Critère 7 : chaque écart, y compris celui sans nœud, est repris en texte.
    const diff = screen.getByRole("region", { name: "Diff de la proposition" });
    const listed = diff.querySelectorAll(".diff-item");
    expect(listed).toHaveLength(3);
    expect(listed[2]).toHaveTextContent("Fuseau horaire : Europe/Paris → Europe/Berlin.");
    expect(within(diff).getByText("3 écarts", { exact: false })).toBeInTheDocument();

    expect(screen.getByText("En Allemagne, une commande expédiée est comptabilisée comme revenu.")).toBeInTheDocument();
    expect(screen.getByText("FR a la même demande.")).toBeInTheDocument();
  });

  it("affiche les actions autorisées, le fil et confirme le retrait au clavier", async () => {
    proposalServer({ detail: (n) => detail(QUEUE.items.find((i) => i.id === n)!, {
      viewer: { ...VIEWER, can_revise: true, can_close: true },
      revisions: [{ rank: 1, commit: "abcdef123", date: "2026-10-30T08:00:00Z", author: "anna.k", note: "Première version", differences: 0 }],
      reviews: [{ account: "claire.m", state: "approved", submitted_at: "2026-10-30T09:00:00Z", body: "", outdated: true }],
    }) });
    render(<Harness />);
    expect(await screen.findByRole("link", { name: "Modifier ma proposition" })).toBeInTheDocument();
    expect(screen.getByText(/revue dépassée/)).toBeInTheDocument();
    expect(screen.getByText(/a envoyé la révision 1/)).toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "Retirer la proposition" });
    await userEvent.click(trigger);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("affiche la justification une fois et les notes des révisions suivantes dans le fil", async () => {
    proposalServer({ detail: (n) => detail(QUEUE.items.find((i) => i.id === n)!, {
      revisions: [
        { rank: 1, commit: "abcdef123", date: "2026-10-30T08:00:00Z", author: "anna.k", note: "", differences: 0 },
        { rank: 2, commit: "fedcba123", date: "2026-11-11T14:05:00Z", author: "anna.k", note: "Correction de la définition", differences: 1 },
      ],
    }) });
    render(<Harness />);
    const thread = await screen.findByRole("region", { name: "Fil de la proposition" });
    expect(screen.getAllByText("En Allemagne, une commande expédiée est comptabilisée comme revenu.")).toHaveLength(1);
    expect(within(thread).getByText(/a envoyé la révision 1/)).toBeInTheDocument();
    expect(within(thread).getByText("Correction de la définition")).toBeInTheDocument();
  });

  it("ordonne les instants et n'annonce bloquante que la dernière demande active", async () => {
    proposalServer({ detail: (n) => detail(QUEUE.items.find((i) => i.id === n)!, {
      revisions: [{ rank: 2, commit: "abcdef123", date: "2026-11-11T14:05:00+01:00", author: "julien.h", note: "Correction", differences: 1 }],
      comments: [{ account: "anna.k", body: "Merci", created_at: "2026-11-11T13:20:00Z" }],
      reviews: [
        { account: "claire.m", state: "changes_requested", submitted_at: "2026-11-11T13:00:00Z", body: "À corriger", outdated: true, blocking: false },
        { account: "claire.m", state: "approved", submitted_at: "2026-11-11T13:10:00Z", body: "", outdated: false, blocking: false },
        { account: "marc.d", state: "changes_requested", submitted_at: "2026-11-11T13:15:00Z", body: "Encore à corriger", outdated: true, blocking: true },
      ],
    }) });
    render(<Harness />);
    const thread = await screen.findByRole("region", { name: "Fil de la proposition" });
    const rows = await within(thread).findAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("À corriger"), expect.stringContaining("Julien H. a envoyé la révision 2"),
      expect.stringContaining("a approuvé"), expect.stringContaining("Encore à corriger"), expect.stringContaining("Merci"),
    ]);
    expect(rows[0]).not.toHaveTextContent("toujours bloquante");
    expect(rows[3]).toHaveTextContent("demande toujours bloquante");
  });

  it("distingue une demande remplacée d'une demande encore bloquante", async () => {
    proposalServer({ detail: (n) => detail(QUEUE.items.find((i) => i.id === n)!, {
      reviews: [
        { account: "claire.m", state: "changes_requested", submitted_at: "2026-11-11T13:00:00Z", body: "Demande remplacée", outdated: true, blocking: false },
        { account: "claire.m", state: "approved", submitted_at: "2026-11-11T13:10:00Z", body: "", outdated: false, blocking: false },
        { account: "julien.h", state: "changes_requested", submitted_at: "2026-11-11T13:15:00Z", body: "Demande active", outdated: true, blocking: true },
      ],
    }) });
    render(<Harness />);
    const thread = await screen.findByRole("region", { name: "Fil de la proposition" });
    const replaced = await within(thread).findByText("Demande remplacée");
    expect(replaced.closest("li")).not.toHaveTextContent("toujours bloquante");
    expect(within(thread).getByText("Demande active").closest("li")).toHaveTextContent("demande toujours bloquante");
  });

  it("l'auteur ne peut pas approuver : bouton grisé et raison (critère 4)", async () => {
    const reason = "Vous êtes l'auteur de cette proposition : un autre compte doit l'approuver.";
    const server = proposalServer({
      detail: (n) => detail(QUEUE.items.find((i) => i.id === n)!, { viewer: { ...VIEWER, account: "anna.k", can_review: false, review_reason: reason } }),
    });
    render(<Harness />);
    const approve = await screen.findByRole("button", { name: "Approuver (0 / 2)" });
    await waitFor(() => expect(approve).toHaveAttribute("aria-disabled", "true"));
    expect(approve).toHaveAccessibleDescription(reason);
    expect(screen.getByRole("tooltip")).toHaveTextContent(reason);
    await userEvent.click(approve);
    await userEvent.click(screen.getByRole("button", { name: "Demander des changements" }));
    expect(server.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(screen.queryByRole("form", { name: "Demander des changements" })).not.toBeInTheDocument();
  });

  it("approuver relit le décompte et prévient la coque (critère 4)", async () => {
    const changed = vi.fn();
    window.addEventListener(PROPOSALS_CHANGED, changed);
    const server = proposalServer({
      detail: (n, call) => {
        const found = QUEUE.items.find((i) => i.id === n)!;
        return call < 1 ? detail(found) : detail({ ...found, approvals: { obtained: 1, required: 2 } }, { reviews: [
          { account: "claire.m", state: "approved", submitted_at: "2026-10-30T10:00:00+01:00", body: "", outdated: false },
        ] });
      },
    });
    render(<Harness />);
    const approve = await screen.findByRole("button", { name: "Approuver (0 / 2)" });
    await waitFor(() => expect(approve).not.toHaveAttribute("aria-disabled"));
    await userEvent.click(approve);
    expect(await screen.findByRole("button", { name: "Approuver (1 / 2)" })).toBeInTheDocument();
    expect(server.calls.find((c) => c.method === "POST")).toMatchObject({
      path: `${API}/5/reviews`,
      body: { event: "approve", body: "" },
    });
    expect(changed).toHaveBeenCalled();
    await waitFor(() => expect(server.calls.filter((c) => c.path === `${API}/5/graphs`)).toHaveLength(2));
    expect(screen.getByText("a approuvé", { exact: false })).toBeInTheDocument();
    window.removeEventListener(PROPOSALS_CHANGED, changed);
  });

  it("demander des changements exige un commentaire (critère 5)", async () => {
    const server = proposalServer();
    render(<Harness />);
    const ask = await screen.findByRole("button", { name: "Demander des changements" });
    await waitFor(() => expect(ask).not.toHaveAttribute("aria-disabled"));
    await userEvent.click(ask);
    const form = screen.getByRole("form", { name: "Demander des changements" });
    await userEvent.click(within(form).getByRole("button", { name: "Envoyer la demande" }));
    const field = within(form).getByLabelText(/Ce qui doit changer/);
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription("Expliquer ce qui doit changer : la demande part avec ce commentaire.");
    expect(server.calls.filter((c) => c.method === "POST")).toHaveLength(0);

    await userEvent.type(field, "Chiffrer l'écart de 6 %.");
    await userEvent.click(within(form).getByRole("button", { name: "Envoyer la demande" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Demander des changements" })).not.toBeInTheDocument());
    expect(server.calls.find((c) => c.method === "POST")).toMatchObject({
      path: `${API}/5/reviews`,
      body: { event: "request_changes", body: "Chiffrer l'écart de 6 %." },
    });
  });

  it("répondre : commentaire vide refusé, puis envoyé", async () => {
    const server = proposalServer();
    render(<Harness />);
    const reply = await screen.findByLabelText("Répondre");
    await userEvent.click(within(selection()).getByRole("button", { name: "Envoyer" }));
    expect(reply).toHaveAccessibleDescription("Écrire un commentaire avant d'envoyer.");
    expect(server.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    await userEvent.type(reply, "Je regarde demain.");
    await userEvent.click(within(selection()).getByRole("button", { name: "Envoyer" }));
    await waitFor(() => expect(reply).toHaveValue(""));
    expect(server.calls.find((c) => c.method === "POST")).toMatchObject({ path: `${API}/5/comments`, body: { body: "Je regarde demain." } });
  });

  it("prête : « Fusionner », puis l'avis et le lien vers la fiche (critère 6)", async () => {
    window.location.hash = "#/w/groupe-nordis/propositions?domain=tous&n=2";
    const server = proposalServer({
      detail: (n) => detail(QUEUE.items.find((i) => i.id === n)!, { viewer: { ...VIEWER, can_merge: true, merge_reason: null } }),
    });
    const onMerged = vi.fn();
    render(<Harness onMerged={onMerged} />);
    expect(await screen.findByRole("heading", { level: 2, name: "Nouvelle version de Taux de service (v3)" })).toBeInTheDocument();
    const merge = await screen.findByRole("button", { name: "Fusionner" });
    expect(screen.queryByRole("button", { name: /Approuver/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Demander des changements" })).not.toBeInTheDocument();
    await userEvent.click(merge);
    expect(await screen.findByText("Proposition n° 2 fusionnée")).toBeInTheDocument();
    expect(onMerged).toHaveBeenCalledOnce();
    expect(screen.getByText("Taux de service passe en v3 sur la branche principale.")).toBeInTheDocument();
    expect(within(selection()).getAllByRole("link", { name: "Voir la fiche" })[0]).toHaveAttribute(
      "href",
      "#/w/groupe-nordis/fiche/taux-de-service",
    );
    expect(server.calls.find((c) => c.method === "POST")).toMatchObject({ path: `${API}/2/merge`, body: {} });
    expect(server.calls.filter((c) => c.path.startsWith(`${API}/queue`)).length).toBeGreaterThan(1);
  });

  it.each([
    { nature: "access_points" as const, label: "Point d'accès dbx-fr", link: "Voir les connexions", path: "connexions" },
    { nature: "governance" as const, label: "Gouvernance de l'espace", link: "Voir l'administration", path: "administration" },
  ])("fusionne une proposition $nature vers son écran", async ({ nature, label, link, path }) => {
    const shared = item(8, { title: label, document_id: nature === "governance" ? "governance" : "dbx-fr",
      document_kind: nature, document_label: label, nature, entity: null, domain: null,
      base_version: null, version: null, ready_to_merge: true });
    window.location.hash = "#/w/groupe-nordis/propositions?domain=tous&n=8";
    proposalServer({ queue: { ...QUEUE, items: [shared] },
      detail: () => detail(shared, { viewer: { ...VIEWER, can_merge: true, merge_reason: null } }) });
    render(<Harness />);
    expect(await screen.findByRole("heading", { level: 2, name: label })).toBeInTheDocument();
    expect(within(await queueList()).getByText(label)).toBeInTheDocument();
    expect(selection()).not.toHaveTextContent("nouveau document");
    await userEvent.click(await screen.findByRole("button", { name: "Fusionner" }));
    expect(await screen.findByText(`${label} est fusionnée sur la branche principale.`)).toBeInTheDocument();
    expect(within(selection()).getByRole("link", { name: link })).toHaveAttribute("href", `#/w/groupe-nordis/${path}`);
    expect(selection()).not.toHaveTextContent("vnull");
    expect(within(selection()).queryByRole("link", { name: "Voir la fiche" })).not.toBeInTheDocument();
  });

  it.each(["access_points", "governance"] as const)("ne propose pas de fiche pour une proposition %s déjà fusionnée", async (nature) => {
    const shared = item(8, { title: "Changement d'espace", document_kind: nature, nature,
      entity: null, domain: null, state: "merged", base_version: null, version: null });
    window.location.hash = "#/w/groupe-nordis/propositions?status=merged&domain=tous&n=8";
    proposalServer({ queue: { ...QUEUE, items: [shared] } });
    render(<Harness />);
    await screen.findByRole("heading", { level: 2, name: "Changement d'espace" });
    expect(within(selection()).queryByRole("link", { name: "Voir la fiche" })).not.toBeInTheDocument();
    expect(selection()).not.toHaveTextContent("vnull");
  });

  it("[S-0014-08] refus de fusion : ce qui s'est passé et quoi faire, jamais la sortie de git", async () => {
    window.location.hash = "#/w/groupe-nordis/propositions?domain=tous&n=2";
    const raw = "git merge a échoué : CONFLICT (content): Merge conflict in kpis/taux-de-service.yaml";
    proposalServer({
      detail: (n) => detail(QUEUE.items.find((i) => i.id === n)!, { viewer: { ...VIEWER, can_merge: true, merge_reason: null } }),
      merge: { status: 409, json: { detail: { code: "merge_conflict", message: raw } } },
    });
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: "Fusionner" }));
    const banner = await within(selection()).findByRole("alert");
    expect(banner).toHaveTextContent("La fusion provoque un conflit");
    expect(banner).toHaveTextContent("demandez à l'auteur de la reproposer");
    expect(banner).not.toHaveTextContent("CONFLICT");
    expect(banner).not.toHaveTextContent("git merge");
    expect(screen.queryByText("Proposition n° 2 fusionnée")).not.toBeInTheDocument();
  });

  it("une fusion échouée ne signale pas de fusion à la coque", async () => {
    window.location.hash = "#/w/groupe-nordis/propositions?domain=tous&n=2";
    proposalServer({
      detail: (n) => detail(QUEUE.items.find((i) => i.id === n)!, { viewer: { ...VIEWER, can_merge: true, merge_reason: null } }),
      merge: { status: 409, json: { detail: { code: "merge_conflict", message: "Conflit" } } },
    });
    const onMerged = vi.fn();
    render(<Harness onMerged={onMerged} />);
    await userEvent.click(await screen.findByRole("button", { name: "Fusionner" }));
    expect(await within(selection()).findByRole("alert")).toHaveTextContent("La fusion provoque un conflit");
    expect(onMerged).not.toHaveBeenCalled();
  });

  it("[S-0014-08] la proposition a bougé depuis l'affichage : le refus relit le détail et garde le message", async () => {
    window.location.hash = "#/w/groupe-nordis/propositions?domain=tous&n=2";
    const server = proposalServer({
      detail: (n) => detail(QUEUE.items.find((i) => i.id === n)!, { viewer: { ...VIEWER, can_merge: true, merge_reason: null } }),
      merge: { status: 409, json: { detail: { code: "head_changed", message: "GitHub a répondu 409 : Head branch was modified." } } },
    });
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: "Fusionner" }));
    const banner = await within(selection()).findByRole("alert");
    expect(banner).toHaveTextContent("La proposition a changé depuis son affichage");
    expect(banner).not.toHaveTextContent("Head branch");
    await waitFor(() => expect(server.calls.filter((c) => c.path === `${API}/2`)).toHaveLength(2));
    await waitFor(() => expect(server.calls.filter((c) => c.path.startsWith(`${API}/queue`))).toHaveLength(2));
    expect(within(selection()).getByRole("alert")).toHaveTextContent("faites approuver la proposition de nouveau");
  });

  it("[S-0014-08] proposition déjà fusionnée ailleurs : pas de relecture, le message reste", async () => {
    window.location.hash = "#/w/groupe-nordis/propositions?domain=tous&n=2";
    const server = proposalServer({
      detail: (n) => detail(QUEUE.items.find((i) => i.id === n)!, { viewer: { ...VIEWER, can_merge: true, merge_reason: null } }),
      merge: { status: 409, json: { detail: { code: "not_open", message: "La proposition #2 n'est plus ouverte." } } },
    });
    render(<Harness />);
    await userEvent.click(await screen.findByRole("button", { name: "Fusionner" }));
    expect(await within(selection()).findByRole("alert")).toHaveTextContent("La proposition n'est plus ouverte");
    expect(server.calls.filter((c) => c.path.startsWith(`${API}/queue`))).toHaveLength(1);
  });

  it("[S-0014-09] changer de statut vide la file le temps du chargement, et une réponse tardive de l'ancien filtre ne l'écrase pas", async () => {
    const answers = new Map<string, (queue: ProposalQueue) => void>();
    const asked: string[] = [];
    fakeServer(({ path }) => {
      if (!path.startsWith(`${API}/queue`)) return undefined;
      const status = new URL(`http://srv${path}`).searchParams.get("status")!;
      asked.push(status);
      return new Promise((resolve) => answers.set(status, (json) => resolve({ json })));
    });
    render(<Harness />);
    await waitFor(() => expect(asked).toEqual(["open"]));
    answers.get("open")!({ ...QUEUE, items: [DE] });
    const open = await queueList();
    expect(within(open).getAllByRole("link")).toHaveLength(1);

    // Les fusionnées tardent : la file ouverte ne reste pas affichée sous le filtre « Fusionnées ».
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Statut" }), "merged");
    expect(await screen.findByText("Chargement des propositions…")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "File des propositions" })).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Statut" })).toHaveValue("merged");

    // On revient aux ouvertes puis on repart sur les fusionnées : la réponse de la première
    // demande « Fusionnées », arrivée après, ne doit pas masquer la dernière.
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Statut" }), "closed");
    await waitFor(() => expect(asked).toEqual(["open", "merged", "closed"]));
    answers.get("closed")!({ ...QUEUE, items: [item(7, { state: "closed" })] });
    expect(await queueList()).toBeInTheDocument();
    answers.get("merged")!({ ...QUEUE, items: [item(9, { state: "merged" }), item(8, { state: "merged" })] });
    await waitFor(() => expect(within(screen.getByRole("list", { name: "File des propositions" })).getAllByRole("link")).toHaveLength(1));
    expect(screen.getByRole("combobox", { name: "Statut" })).toHaveValue("closed");
  });

  it("seul habilité : la proposition porte la mention « Fusionnée sans revue » (critère 12)", async () => {
    const solo = item(2, { ...SERVICE, merge_mode: "no_other_eligible", mention: "Fusionnée sans revue : aucun autre compte habilité" });
    window.location.hash = "#/w/groupe-nordis/propositions?domain=tous&n=2";
    proposalServer({ queue: { ...QUEUE, items: [solo] } });
    render(<Harness />);
    expect(await within(await screen.findByRole("region", { name: "Proposition sélectionnée" })).findByText("Fusionnée sans revue : aucun autre compte habilité")).toBeInTheDocument();
  });

  it("revue ordinaire : pas de mention « sans revue »", async () => {
    window.location.hash = "#/w/groupe-nordis/propositions?domain=tous&n=2";
    proposalServer({ queue: { ...QUEUE, items: [{ ...SERVICE, merge_mode: "reviewed" }] } });
    render(<Harness />);
    expect(await screen.findByRole("heading", { level: 2, name: "Nouvelle version de Taux de service (v3)" })).toBeInTheDocument();
    expect(within(selection()).queryByText(/sans revue/)).not.toBeInTheDocument();
  });
});

describe("diffMarks", () => {
  it("à gauche seulement le retiré, à droite modifié, ajouté ou surchargé, avec le verdict", () => {
    const report: DiffReport = {
      ...REPORT,
      differences: [
        ...REPORT.differences,
        { ...REPORT.differences[0], kind: "added", node_ref: { base: null, other: "n09" }, classification: "to_verify", severity: "warn" },
        { ...REPORT.differences[0], kind: "removed", node_ref: { base: "n04", other: null }, classification: "cosmetic", severity: "info" },
      ],
    };
    expect(diffMarks(report)).toEqual({
      base: { n04: "removed" },
      other: { n02: "modified", n03: "overridden", n09: "added" },
      baseNotes: { n04: "Sans effet" },
      otherNotes: { n02: "Divergence critique", n03: "Normal", n09: "À examiner" },
    });
  });
});

it("affiche le nom dans la file, le filtre et le détail", async () => {
  proposalServer(); render(<Harness named />);
  expect(await screen.findByRole("heading", { name: "Surcharge sur Revenu net — Nordis Allemagne" })).toBeInTheDocument();
  expect(within(await queueList()).getByText("Revenu net · Nordis Allemagne")).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "Nordis Allemagne" })).toHaveValue("nordis-de");
});
