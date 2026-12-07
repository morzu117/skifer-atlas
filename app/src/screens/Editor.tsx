import { ReactFlowProvider, useReactFlow, useViewport } from "@xyflow/react";
import { isTauri } from "@tauri-apps/api/core";
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type RefObject } from "react";
import { api, ApiError, UnreachableError, type CheckResult, type EditorDocument, type Issue, type Proposal, type Workspace } from "../api";
import { Banner } from "../components/Banner";
import { Confirmation } from "../components/Confirmation";
import { Icon, type IconName } from "../components/Icon";
import { Select } from "../components/Select";
import { entityLabel, ago, plural, slugify } from "../format";
import { explain, type Explained } from "../messages";
import { href, replace, type Params } from "../router";
import { BottomPanel, DIALECTS, type BottomTab, type Dialect } from "../editor/BottomPanel";
import { Canvas, type Tool } from "../editor/Canvas";
import { Palette } from "../editor/Palette";
import { Properties } from "../editor/Properties";
import { SubmitDialog } from "../editor/SubmitDialog";
import { draftJustification } from "../editor/draftJustification";
import {
  apply,
  autoLayout,
  edgesOf,
  emptyHistory,
  GRID,
  NO_INPUT,
  nextId,
  OpError,
  outputOf,
  overriddenIds,
  placeNear,
  record,
  redo,
  snap,
  undo,
  variationPoints,
  viewNodes,
  type History,
  type NodeType,
  type Op,
  type Positions,
  type Raw,
} from "../editor/model";

// Éditeur de graphe (10.3, plan 0013). Plein écran, sans barre latérale. Le document YAML
// (analysé en JSON) est l'unique état ; le canevas, les formulaires et la vue YAML en sont
// des projections. Chaque modification est une opération annulable ; la validation part au
// serveur 300 ms après la dernière frappe, le brouillon s'enregistre en local peu après.

// CodeMirror ne se charge qu'à la première ouverture de la vue YAML.
const YamlView = lazy(() => import("../editor/YamlView").then((m) => ({ default: m.YamlView })));

// Un chargement abandonné peut être suivi d'un remontage ; le marqueur expire
// même si aucun chargement ne réussit ensuite.
const newlyCreated = new Map<string, ReturnType<typeof setTimeout>>();
function markNewlyCreated(key: string) {
  clearTimeout(newlyCreated.get(key));
  newlyCreated.set(key, setTimeout(() => newlyCreated.delete(key), 30_000));
}
function consumeNewlyCreated(key: string): boolean {
  const timer = newlyCreated.get(key);
  if (timer === undefined) return false;
  clearTimeout(timer);
  newlyCreated.delete(key);
  return true;
}

const CHECK_DELAY = 300;
const SAVE_DELAY = 800;
const CLOSE_SAVE_TIMEOUT = 2000;
// Centre d'un nœud de 184 px pour « Aller au nœud ».
const NODE_CENTER = { x: 92, y: 40 };

type Session = { doc: Raw; positions: Positions; highest: number; history: History };
type Load = { kind: "loading" } | { kind: "ready"; info: EditorDocument } | { kind: "error"; error: Explained };
type Yaml = { text: string; issues: Issue[]; check?: CheckResult | null };

const isRaw = (value: unknown): value is Raw => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

/** Positions connues, complétées par la disposition automatique pour les nœuds sans place. */
function placed(nodes: ReturnType<typeof viewNodes>, positions: Positions | null | undefined): Positions {
  const known = positions ?? {};
  const missing = nodes.some((n) => !known[n.id]);
  return missing ? { ...autoLayout(nodes), ...known } : { ...known };
}

export function Editor({ ws, params, heading }: { ws: Workspace; params: Params; heading: RefObject<HTMLHeadingElement> }) {
  const from = params.from ?? "";
  if (!from && !params.proposal && params.variant_of) return <NewVariant key={params.variant_of} ws={ws} kpiId={params.variant_of} heading={heading} />;
  if (!from && !params.proposal) return <NewDocument ws={ws} heading={heading} />;
  return (
    <ReactFlowProvider>
      <Session key={`${ws.id}/${from}/${params.proposal ?? ""}`} ws={ws} id={from} proposalNumber={params.proposal ? Number(params.proposal) : undefined} heading={heading} />
    </ReactFlowProvider>
  );
}

function NewVariant({ ws, kpiId, heading }: { ws: Workspace; kpiId: string; heading: RefObject<HTMLHeadingElement> }) {
  const [existing, setExisting] = useState<string[] | null>(null);
  const [entity, setEntity] = useState("");
  const [mode, setMode] = useState<"override" | "from_scratch">("override");
  const [owner, setOwner] = useState(ws.account);
  const [justification, setJustification] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Explained | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [resume, setResume] = useState<string | null>(null);
  const ids = { entity: useId(), owner: useId(), justification: useId() };

  useEffect(() => {
    let alive = true;
    api.sheet(ws.id, kpiId)
      .then((sheet) => {
        if (!alive) return;
        const taken = sheet.variants.map((variant) => variant.entity);
        setExisting(taken);
        setEntity((current) => current && ws.entities.includes(current) && !taken.includes(current)
          ? current
          : ws.entities.find((candidate) => !taken.includes(candidate)) ?? "");
      })
      .catch((reason) => {
        if (alive && !(reason instanceof UnreachableError)) setFailure(explain(reason));
      });
    return () => { alive = false; };
  }, [ws.id, ws.entities, kpiId]);

  const available = ws.entities.filter((candidate) => !existing?.includes(candidate));
  const loading = existing === null && !failure;

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (!entity || !available.includes(entity)) found.entity = "Choisir une entité sans déclinaison.";
    if (!owner.trim()) found.owner = "Indiquer le propriétaire.";
    if (!justification.trim()) found.justification = "Expliquer pourquoi cette déclinaison est nécessaire.";
    setErrors(found);
    setFailure(null);
    setResume(null);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await api.editorNewVariant(ws.id, { kpi_id: kpiId, entity, mode, owner: owner.trim(), justification: justification.trim() });
      markNewlyCreated(`${ws.id}/${kpiId}--${entity}`);
      replace(href.editor(ws.id, { from: `${kpiId}--${entity}` }));
    } catch (reason) {
      setBusy(false);
      if (reason instanceof ApiError && ["document_exists", "invalid_entity", "draft_exists"].includes(reason.code)) {
        setErrors({ entity: reason.message });
        if (reason.code === "draft_exists") setResume(`${kpiId}--${entity}`);
      } else setFailure(explain(reason));
    }
  }

  return (
    <div className="editor-page">
      <header className="editor-head">
        <div className="editor-head-start">
          <a className="editor-back" href={href.document(ws.id, kpiId, { tab: "declinaisons" })}>
            <Icon name="back" className="icon-sm" />
            {kpiId}
          </a>
        </div>
      </header>
      <main className="editor-new">
        <form className="card form editor-new-card" onSubmit={submit} noValidate>
          <h1 ref={heading} tabIndex={-1}>Nouvelle déclinaison de {kpiId}</h1>
          <p className="muted">Le brouillon reste sur ce poste jusqu'à la soumission d'une proposition.</p>
          {/* Le chargement s'annonce sans occuper de place : la liste qui arrive ne déplace pas le
              formulaire sous le pointeur, et un choix fait pendant ce temps n'est pas perdu. */}
          <p role="status" className="sr-only">{loading ? "Chargement des entités…" : ""}</p>
          {existing !== null && available.length === 0 ? <p>Aucune entité de cet espace n'est disponible pour une nouvelle déclinaison.</p> : null}
          <div className="field">
            <label htmlFor={ids.entity}>Entité<span className="required"> requise</span></label>
            <Select id={ids.entity} value={entity} aria-invalid={errors.entity ? true : undefined} aria-describedby={errors.entity ? `${ids.entity}-error` : undefined} onChange={(event) => { setEntity(event.target.value); setResume(null); }}>
              <option value="">{loading ? "Chargement des entités…" : "Choisir…"}</option>
              {available.map((value) => <option key={value} value={value}>{entityLabel(ws, value) === value ? value : `${entityLabel(ws, value)} (${value})`}</option>)}
            </Select>
            {errors.entity && <span id={`${ids.entity}-error`} className="field-error">{errors.entity}</span>}
            {resume && <a href={href.editor(ws.id, { from: resume })}>Reprendre le brouillon</a>}
          </div>
          <fieldset className="prop">
            <legend className="prop-label">Mode</legend>
            <span className="radios">
              <label className="radio"><input type="radio" name="mode" value="override" checked={mode === "override"} onChange={() => setMode("override")} /> Surcharge du canonique</label>
              <label className="radio"><input type="radio" name="mode" value="from_scratch" checked={mode === "from_scratch"} onChange={() => setMode("from_scratch")} /> Graphe indépendant</label>
            </span>
          </fieldset>
          <p className="muted">{mode === "override" ? "Vous remplacerez les nœuds nécessaires du canonique." : "Vous construirez un graphe à partir d'un canevas vide."}</p>
          <div className="field">
            <label htmlFor={ids.owner}>Propriétaire<span className="required"> requis</span></label>
            <input id={ids.owner} value={owner} aria-invalid={errors.owner ? true : undefined} aria-describedby={errors.owner ? `${ids.owner}-error` : undefined} onChange={(event) => setOwner(event.target.value)} />
            {errors.owner && <span id={`${ids.owner}-error`} className="field-error">{errors.owner}</span>}
          </div>
          <div className="field">
            <label htmlFor={ids.justification}>Justification<span className="required"> requise</span></label>
            <textarea id={ids.justification} value={justification} aria-invalid={errors.justification ? true : undefined} aria-describedby={errors.justification ? `${ids.justification}-error` : undefined} onChange={(event) => setJustification(event.target.value)} />
            {errors.justification && <span id={`${ids.justification}-error`} className="field-error">{errors.justification}</span>}
          </div>
          {failure && <Banner tone="bad" title={failure.title}>{failure.text}</Banner>}
          <div className="actions">
            <button type="submit" className="btn btn-primary" disabled={busy || existing === null || available.length === 0}>{busy ? "Création…" : "Créer et ouvrir l'éditeur"}</button>
            <a className="btn btn-neutral" href={href.document(ws.id, kpiId, { tab: "declinaisons" })}>Annuler</a>
          </div>
        </form>
      </main>
    </div>
  );
}

// --- nouveau document -------------------------------------------------------------------

function NewDocument({ ws, heading }: { ws: Workspace; heading: RefObject<HTMLHeadingElement> }) {
  const [kind, setKind] = useState<"kpi" | "concept">("kpi");
  const [label, setLabel] = useState("");
  const [id, setId] = useState("");
  const [edited, setEdited] = useState(false);
  const [domain, setDomain] = useState(ws.domains[0] ?? "");
  const [owner, setOwner] = useState(ws.account);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<Explained | null>(null);
  const [resume, setResume] = useState<string | null>(null);
  const ids = { label: useId(), id: useId(), domain: useId(), owner: useId() };
  const slug = edited ? id : slugify(label);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: Record<string, string> = {};
    if (!label.trim()) found.label = "Donner un libellé.";
    if (!/^[a-z0-9][a-z0-9-]{1,63}(?![\s\S])/.test(slug) || slug.includes("--")) found.id = "De 2 à 64 caractères : minuscules, chiffres et tirets, en commençant par une lettre ou un chiffre, sans double tiret.";
    if (!domain || !ws.domains.includes(domain)) found.domain = ws.domains.length
      ? "Choisir un domaine."
      : "Aucun domaine disponible : créez d'abord un domaine dans l'Administration.";
    if (!owner.trim()) found.owner = "Indiquer le propriétaire.";
    setErrors(found);
    setFailure(null);
    setResume(null);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await api.editorNew(ws.id, { kind, id: slug, label: label.trim(), domain, owner: owner.trim() });
      markNewlyCreated(`${ws.id}/${slug}`);
      replace(href.editor(ws.id, { from: slug }));
    } catch (reason) {
      setBusy(false);
      if (reason instanceof ApiError && ["document_exists", "invalid_document", "draft_exists"].includes(reason.code)) {
        setErrors({ id: reason.message });
        if (reason.code === "draft_exists") setResume(slug);
      }
      else setFailure(explain(reason));
    }
  }

  const describe = (key: string) => (errors[key] ? `${ids[key as keyof typeof ids]}-error` : undefined);
  return (
    <div className="editor-page">
      <header className="editor-head">
        <div className="editor-head-start">
          <a className="editor-back" href={href.view(ws.id)}>
            <Icon name="back" className="icon-sm" />
            Catalogue
          </a>
        </div>
      </header>
      <main className="editor-new">
        <form className="card form editor-new-card" onSubmit={submit} noValidate>
          <h1 ref={heading} tabIndex={-1}>
            Nouveau concept ou KPI
          </h1>
          <p className="muted">Le document s'enregistre aussitôt en brouillon local, sur ce poste ; il ne part au dépôt qu'à la soumission.</p>
          <fieldset className="prop">
            <legend className="prop-label">Type</legend>
            <span className="radios">
              {(["kpi", "concept"] as const).map((value) => (
                <label key={value} className="radio">
                  <input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} />
                  {value === "kpi" ? "KPI" : "Concept"}
                </label>
              ))}
            </span>
          </fieldset>
          {(
            [
              ["label", "Libellé", label, (v: string) => setLabel(v), false],
              ["id", "Identifiant", slug, (v: string) => (setEdited(true), setId(v)), true],
              ["owner", "Propriétaire", owner, (v: string) => setOwner(v), false],
            ] as const
          ).map(([key, name, value, change, mono]) => (
            <div className="field" key={key}>
              <label htmlFor={ids[key]}>
                {name}
                <span className="required"> requis</span>
              </label>
              <input
                id={ids[key]}
                className={mono ? "mono" : undefined}
                value={value}
                aria-invalid={errors[key] ? true : undefined}
                aria-describedby={describe(key)}
                onChange={(event) => { change(event.target.value); setResume(null); }}
              />
              {key === "id" && resume && <a href={href.editor(ws.id, { from: resume })}>Reprendre le brouillon</a>}
              {errors[key] && (
                <span id={`${ids[key]}-error`} className="field-error">
                  {errors[key]}
                </span>
              )}
            </div>
          ))}
          <div className="field">
            <label htmlFor={ws.domains.length ? ids.domain : undefined}>
              Domaine<span className="required"> requis</span>
            </label>
            {ws.domains.length ? <Select id={ids.domain} value={domain} aria-describedby={describe("domain")} onChange={(event) => setDomain(event.target.value)}>
              <option value="">Choisir…</option>
              {ws.domains.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </Select> : <>
              <span className="field-hint">{ws.git_remote
                ? "Aucun domaine. Un référent crée les domaines dans l'Administration."
                : "Aucun domaine. Rattachez un dépôt distant puis créez un domaine dans l'Administration."}</span>
              <a href={href.view(ws.id, "administration")}>Administration</a>
            </>}
            {errors.domain && (
              <span id={`${ids.domain}-error`} className="field-error">
                {errors.domain}
              </span>
            )}
          </div>
          {failure && (
            <Banner tone="bad" title={failure.title}>
              {failure.text}
            </Banner>
          )}
          <div className="actions">
            <button type="submit" className="btn btn-primary" disabled={busy}>
              {busy ? "Création…" : "Créer et ouvrir l'éditeur"}
            </button>
            <a className="btn btn-neutral" href={href.view(ws.id)}>
              Annuler
            </a>
          </div>
        </form>
      </main>
    </div>
  );
}

// --- session d'édition ------------------------------------------------------------------

function Session({ ws, id, proposalNumber, heading }: { ws: Workspace; id: string; proposalNumber?: number; heading: RefObject<HTMLHeadingElement> }) {
  const flow = useReactFlow();
  const { zoom } = useViewport();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [session, setSession] = useState<Session | null>(null);
  const current = useRef<Session | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>("select");
  const [emptyGraphOpen, setEmptyGraphOpen] = useState(false);
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [tab, setTab] = useState<BottomTab>("problems");
  const [dialect, setDialect] = useState<Dialect>("databricks");
  const [notice, setNotice] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [resumed, setResumed] = useState<{ savedAt: string; base: number | null } | null>(null);
  const [yaml, setYaml] = useState<Yaml | null>(null);
  const [submitting, setSubmitting] = useState<{ document: Raw; yaml: string } | null>(null);
  const [submissionText, setSubmissionText] = useState<{ text: string; base: string } | null>(null);
  const [submitted, setSubmitted] = useState<Proposal | null>(null);
  const [kpis, setKpis] = useState<{ value: string; label: string }[]>([]);
  const [, setTick] = useState(0);
  const checkSeq = useRef(0);
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checkedDoc = useRef<Raw | null>(null);
  const failedDoc = useRef<Raw | null>(null);
  const yamlRef = useRef<Yaml | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSave = useRef(false);
  const closedRef = useRef(false);
  const saveInFlight = useRef<Promise<void> | null>(null);
  const infoRef = useRef<EditorDocument | null>(null);
  const restoreHeadingFocus = useRef(false);
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const restartTrigger = useRef<HTMLButtonElement>(null);
  const updateYaml = useCallback((fn: (value: Yaml | null) => Yaml | null) => {
    const next = fn(yamlRef.current);
    yamlRef.current = next;
    setYaml(next);
  }, []);

  const commit = useCallback((next: Session) => {
    if (closedRef.current) return;
    if (current.current?.doc !== next.doc) {
      checkedDoc.current = null;
      failedDoc.current = null;
      checkSeq.current++;
      setCheck(null);
      setChecking(false);
    }
    pendingSave.current = true;
    current.current = next;
    setSession(next);
    setRevision((r) => r + 1);
  }, []);

  // Ouverture : copie de la version courante, ou brouillon local repris.
  useEffect(() => {
    let alive = true;
    (proposalNumber ? api.editorRevision(ws.id, proposalNumber) : api.editorOpen(ws.id, id))
      .then((info) => {
        if (!alive) return;
        const draft = info.draft;
        const doc = draft ? draft.document : info.document;
        const nodes = viewNodes(doc, info.mode, info.canonical);
        const start: Session = {
          doc,
          positions: placed(nodes, draft?.positions && Object.keys(draft.positions).length ? draft.positions : info.positions),
          highest: Math.max(info.highest, draft?.highest ?? 0),
          history: emptyHistory(),
        };
        current.current = start;
        setSession(start);
        infoRef.current = info;
        if (draft?.yaml_text != null) updateYaml(() => ({ text: draft.yaml_text!, issues: [] }));
        const created = consumeNewlyCreated(`${ws.id}/${id}`);
        if (draft) {
          setSavedAt(draft.saved_at);
          if (!created) setResumed({ savedAt: draft.saved_at, base: draft.base_version });
        }
        restoreHeadingFocus.current = doc.kind === "concept" && document.activeElement === heading.current;
        setLoad({ kind: "ready", info });
      })
      .catch((reason) => {
        if (alive && !(reason instanceof UnreachableError)) setLoad({ kind: "error", error: explain(reason) });
      });
    api
      .catalog(ws.id, { q: "", domain: "", owner: "", status: "", kind: "kpi" })
      .then((rows) => alive && setKpis(rows.filter((r) => r.id !== id).map((r) => ({ value: r.id, label: `${r.label} (${r.id})` }))))
      .catch(() => undefined);
    return () => { alive = false; };
  }, [ws.id, id, proposalNumber, updateYaml]);

  useEffect(() => {
    if (load.kind === "ready" && restoreHeadingFocus.current) {
      heading.current?.focus();
      restoreHeadingFocus.current = false;
    }
  }, [load.kind, heading]);

  const info = load.kind === "ready" ? load.info : null;
  const doc = session?.doc ?? null;

  const runCheck = useCallback(
    async (document: Raw, node: string | null) => {
      if (checkTimer.current) clearTimeout(checkTimer.current);
      checkTimer.current = null;
      const seq = ++checkSeq.current;
      setChecking(true);
      try {
        const result = await api.editorCheck(ws.id, document, node, id);
        if (seq === checkSeq.current && current.current?.doc === document) {
          checkedDoc.current = document;
          failedDoc.current = null;
          setCheck(result);
        }
        return result;
      } catch (reason) {
        if (seq === checkSeq.current) {
          checkedDoc.current = null;
          failedDoc.current = document;
          setCheck(null);
          const error = explain(reason);
          setNotice(`${error.title} : ${error.text}`);
        }
        return null;
      } finally {
        if (seq === checkSeq.current) setChecking(false);
      }
    },
    [ws.id, id],
  );

  // Validation à la frappe, temporisée.
  useEffect(() => {
    if (!doc || yaml) return;
    checkTimer.current = setTimeout(() => void runCheck(doc, selected), CHECK_DELAY);
    return () => { if (checkTimer.current) clearTimeout(checkTimer.current); };
  }, [doc, selected, yaml, runCheck]);

  // Déclenche aussi l'écriture en attente au départ de l'écran ou de la page.
  const flushDraft = useCallback((keepalive = false) => {
    if (closedRef.current) return saveInFlight.current ?? Promise.resolve();
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const s = current.current;
    const details = infoRef.current;
    if (!pendingSave.current || !s || !details) return saveInFlight.current ?? Promise.resolve();
    pendingSave.current = false;
    setSaving(true);
    const draft = { document: s.doc, positions: s.positions, highest: s.highest,
      base_version: details.base_version, yaml_text: yamlRef.current?.text ?? null };
    // Les PUT restent ordonnés ; une suppression attend la dernière écriture lancée.
    const save = async () => {
      if (closedRef.current) return;
      return proposalNumber ? api.saveRevisionDraft(ws.id, proposalNumber, draft, keepalive) : api.saveDraft(ws.id, id, draft, keepalive);
    };
    const writing = (saveInFlight.current ? saveInFlight.current.then(save) : save())
      .then((saved) => { if (saved && !closedRef.current) setSavedAt(saved.saved_at); })
      .catch(() => {
        if (!closedRef.current) {
          pendingSave.current = true;
          setNotice("Le brouillon n'a pas pu être enregistré sur ce poste.");
        }
      })
      .finally(() => {
        if (saveInFlight.current === writing) { saveInFlight.current = null; setSaving(false); }
      });
    saveInFlight.current = writing;
    return writing;
  }, [ws.id, id, proposalNumber]);
  useEffect(() => {
    if (revision === 0 || !info || submitted || closedRef.current || !pendingSave.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => flushDraft(), SAVE_DELAY);
  }, [revision, info, submitted, flushDraft]);
  useEffect(() => {
    const tauri = isTauri();
    const onPageHide = () => { void flushDraft(true); };
    const onVisibilityChange = () => { if (document.visibilityState === "hidden") void flushDraft(true); };
    if (!tauri) window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVisibilityChange);
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let closing = false;
    if (tauri) {
      void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
        if (disposed) return;
        const window = getCurrentWindow();
        const stop = await window.onCloseRequested(async (event) => {
          event.preventDefault();
          if (closing) return;
          closing = true;
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              flushDraft(),
              new Promise<void>((resolve) => { timeout = setTimeout(resolve, CLOSE_SAVE_TIMEOUT); }),
            ]);
            await window.destroy();
          } catch (reason) {
            closing = false;
            const error = explain(reason);
            setNotice(`${error.title} : ${error.text}`);
          } finally {
            clearTimeout(timeout);
          }
        });
        if (disposed) stop();
        else unlisten = stop;
      }).catch((reason) => {
        if (!disposed) { const error = explain(reason); setNotice(`${error.title} : ${error.text}`); }
      });
    }
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      void flushDraft();
    };
  }, [flushDraft]);

  // « Enregistré il y a n min » reste juste.
  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  /** Applique des opérations comme une seule entrée d'historique ; refus expliqué. */
  const dispatch = useCallback(
    (ops: Op | Op[], change: Partial<Pick<Session, "positions" | "highest">> = {}) => {
      const s = current.current;
      if (!s || closedRef.current) return false;
      const list = Array.isArray(ops) ? ops : [ops];
      let after = s.doc;
      try {
        for (const op of list) after = apply(after, op);
      } catch (error) {
        if (error instanceof OpError) {
          setNotice(error.message);
          return false;
        }
        throw error;
      }
      setNotice(null);
      commit({ ...s, ...change, doc: after, history: record(s.history, { op: list[0], before: s.doc, after }) });
      return true;
    },
    [commit],
  );

  const mode = info?.mode ?? "canonical";
  const canonical = info?.canonical ?? null;
  const nodes = useMemo(() => (doc ? viewNodes(doc, mode, canonical) : []), [doc, mode, canonical]);
  const locked = mode === "override";
  const selectedNode = nodes.find((n) => n.id === selected) ?? null;
  const output = doc ? outputOf(mode === "override" && canonical ? canonical : doc) : undefined;

  const step = (direction: "undo" | "redo") => {
    if (closedRef.current) return;
    const s = current.current;
    if (!s) return;
    const moved = direction === "undo" ? undo(s.history) : redo(s.history);
    if (!moved) return;
    setNotice(null);
    commit({ ...s, doc: moved.document, history: moved.history, positions: placed(viewNodes(moved.document, mode, canonical), s.positions) });
  };

  const addNode = (type: NodeType, at?: { x: number; y: number }) => {
    const s = current.current;
    if (!s || locked) return;
    const { id: created, highest } = nextId(s.doc, s.highest);
    const ops: Op[] = [{ kind: "add_node", type, id: created }];
    const anchor = !at && selected && !NO_INPUT.includes(type) && nodes.some((n) => n.id === selected) ? selected : undefined;
    if (anchor) ops.push({ kind: "connect", source: anchor, target: created });
    const position = at ?? placeNear(s.positions, anchor);
    if (dispatch(ops, { highest, positions: { ...s.positions, [created]: position } })) {
      setSelected(created);
      setEmptyGraphOpen(false);
      setPending(null);
    }
  };

  const duplicate = (source: string) => {
    const s = current.current;
    if (!s) return;
    const { id: copy, highest } = nextId(s.doc, s.highest);
    const base = s.positions[source] ?? { x: GRID, y: GRID };
    if (dispatch({ kind: "duplicate", id: source, copy }, { highest, positions: { ...s.positions, [copy]: { x: base.x + 2 * GRID, y: base.y + 2 * GRID } } })) {
      setSelected(copy);
    }
  };

  const removeNode = (target: string) => {
    if (locked) return;
    if (dispatch({ kind: "remove", id: target }) && selected === target) setSelected(null);
  };

  const onSelect = (target: string | null) => {
    if (tool === "edge") {
      if (!target) return setPending(null);
      if (!pending) return setPending(target);
      dispatch({ kind: "connect", source: pending, target });
      setPending(null);
      return;
    }
    setSelected(target);
  };

  const move = (target: string, position: { x: number; y: number }) => {
    const s = current.current;
    if (!s) return;
    commit({ ...s, positions: { ...s.positions, [target]: position } });
  };

  const goTo = (target: string) => {
    setTool("select");
    setSelected(target);
    const p = current.current?.positions[target];
    if (p) void flow.setCenter(p.x + NODE_CENTER.x, p.y + NODE_CENTER.y, { zoom: Math.max(zoom, 1), duration: 200 });
  };

  // Annuler / rétablir au clavier, hors champ de saisie (qui garde son propre historique).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (closedRef.current || yaml || typing(event.target)) return;
      if (event.key === "Escape" && pending) {
        event.preventDefault();
        setPending(null);
        return;
      }
      if (!(event.metaKey || event.ctrlKey)) return;
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        step(event.shiftKey ? "redo" : "undo");
      } else if (key === "y") {
        event.preventDefault();
        step("redo");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const enterYaml = async () => {
    if (!doc) return;
    const result = await runCheck(doc, selected);
    if (result && !closedRef.current && current.current?.doc === doc) updateYaml(() => ({ text: result.yaml, issues: result.issues, check: result }));
  };

  // YAML plein écran : analyse puis validation, avec la même temporisation.
  const yamlText = yaml?.text;
  useEffect(() => {
    if (yamlText === undefined) return;
    let alive = true;
    const timer = setTimeout(async () => {
      try {
        const parsed = await api.editorParse(ws.id, yamlText);
        if (!alive) return;
        if (!parsed.document) {
          updateYaml((y) => y && { ...y, issues: parsed.issues, check: null });
          return;
        }
        const result = await api.editorCheck(ws.id, parsed.document, null, id);
        if (alive) updateYaml((y) => y && { ...y, issues: result.issues, check: result });
      } catch (reason) {
        if (alive) { const error = explain(reason); setNotice(`${error.title} : ${error.text}`); }
      }
    }, CHECK_DELAY);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [yamlText, ws.id, updateYaml]);

  const leaveYaml = async () => {
    const edited = yamlRef.current;
    if (!edited || closedRef.current) return;
    try {
      const parsed = await api.editorParse(ws.id, edited.text);
      if (closedRef.current || !yamlRef.current) return;
      if (yamlRef.current.text !== edited.text) {
        setNotice("Le YAML a changé pendant l'analyse : réessayez de revenir au canevas.");
        return;
      }
      if (!parsed.document) {
        updateYaml((y) => y && { ...y, issues: parsed.issues, check: null });
        setNotice("YAML illisible : corriger l'erreur signalée pour revenir au canevas.");
        return;
      }
      const next = parsed.document;
      const s = current.current!;
      if (JSON.stringify(next) !== JSON.stringify(s.doc) &&
        !dispatch({ kind: "replace", document: next }, { positions: placed(viewNodes(next, mode, canonical), s.positions) })) {
        setNotice((message) => message ?? "Le YAML n'a pas pu être appliqué au canevas. Corrigez-le, puis réessayez.");
        return;
      }
      setNotice(null);
      setEmptyGraphOpen(false);
      if (next.kind === "concept") setSelected(null);
      updateYaml(() => null);
      pendingSave.current = true;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void flushDraft(), SAVE_DELAY);
    } catch (reason) {
      const error = explain(reason);
      setNotice(`${error.title} : ${error.text}`);
    }
  };

  const startSubmit = () => {
    if (!doc || closedRef.current) return;
    if (checkedDoc.current !== doc) {
      setTab("problems");
      if (checking) {
        setNotice("Validation en cours : réessayer dans un instant.");
        return;
      }
      setNotice(failedDoc.current === doc
        ? "La validation a échoué : nouvelle tentative lancée."
        : "Validation lancée : réessayer dans un instant.");
      void runCheck(doc, selected);
      return;
    }
    if (checking) {
      setNotice("Validation en cours : réessayer dans un instant.");
      return;
    }
    if (!check?.submittable) {
      setTab("problems");
      const errors = check?.issues.filter((i) => i.severity === "error").length ?? 0;
      setNotice(`Soumission bloquée : ${plural(errors, "erreur")} à corriger (onglet Problèmes).`);
      return;
    }
    const base = proposalNumber === undefined ? draftJustification(doc) : "";
    setSubmissionText((previous) => previous && previous.text !== previous.base ? previous : { text: base, base });
    setSubmitting({ document: doc, yaml: check.yaml });
  };

  const onSubmitted = async (proposal: Proposal) => {
    closedRef.current = true;
    setNotice(null);
    setSubmitting(null);
    setSubmitted(proposal);
    pendingSave.current = false;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    await saveInFlight.current;
    await (proposalNumber ? api.deleteRevisionDraft(ws.id, proposalNumber) : api.deleteDraft(ws.id, id)).catch(() => {
      setNotice("La proposition est créée, mais le brouillon local n'a pas pu être supprimé.");
    });
    if (proposalNumber) replace(href.view(ws.id, "propositions", { n: String(proposalNumber), domain: "tous" }));
  };

  const restart = async () => {
    if (!info || closedRef.current) return;
    closedRef.current = true;
    setRestarting(true);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    try {
      await saveInFlight.current;
      await (proposalNumber ? api.deleteRevisionDraft(ws.id, proposalNumber) : api.deleteDraft(ws.id, id));
    } catch (reason) {
      closedRef.current = false;
      // La session reste modifiable et sauvegardable après un refus de suppression.
      pendingSave.current = true;
      const error = explain(reason);
      setNotice(`${error.title} : ${error.text}`);
      setRestarting(false);
      setConfirmRestart(false);
      return;
    }
    pendingSave.current = false;
    const nodes = viewNodes(info.document, info.mode, info.canonical);
    const fresh: Session = { doc: info.document, positions: placed(nodes, info.positions), highest: Math.max(info.highest, session?.highest ?? 0), history: emptyHistory() };
    current.current = fresh;
    checkedDoc.current = null;
    failedDoc.current = null;
    checkSeq.current++;
    setCheck(null);
    setChecking(false);
    updateYaml(() => null);
    setRevision(0);
    setSession(fresh);
    setEmptyGraphOpen(false);
    heading.current?.focus();
    setResumed(null);
    setSavedAt(null);
    setSelected(null);
    setNotice(null);
    setConfirmRestart(false);
    setRestarting(false);
    // Toutes les écritures de l'ancienne session sont terminées : la nouvelle peut éditer.
    closedRef.current = false;
  };

  // --- rendu -------------------------------------------------------------------------------

  if (load.kind !== "ready" || !info || !session || !doc) {
    return (
      <div className="editor-page">
        <header className="editor-head">
          <div className="editor-head-start">
            <a className="editor-back" href={href.view(ws.id)}>
              <Icon name="back" className="icon-sm" />
              Catalogue
            </a>
            <h1 ref={heading} tabIndex={-1} className="editor-title">
              {load.kind === "error" ? "Éditeur" : "Ouverture de l'éditeur…"}
            </h1>
          </div>
        </header>
        <main className="editor-new">
          {load.kind === "error" && (
            <Banner tone="bad" title={load.error.title}>
              {load.error.text}
            </Banner>
          )}
        </main>
      </div>
    );
  }

  const product = isRaw(doc.data_product) ? doc.data_product : {};
  const label = mode !== "canonical" ? `${text(canonical?.label) || text((doc.variant_of as Raw | undefined)?.id)} · ${entityLabel(ws, text(doc.entity))}` : text(doc.label) || id;
  const version = typeof product.version === "number" ? product.version : null;
  const back = proposalNumber ? { href: href.view(ws.id, "propositions", { n: String(proposalNumber), domain: "tous" }), label: "Proposition" } :
    info.kind === "variant"
      ? { href: href.document(ws.id, text((doc.variant_of as Raw | undefined)?.id)), label: text((doc.variant_of as Raw | undefined)?.id) }
      : info.base_version !== null
        ? { href: href.document(ws.id, id), label }
        : { href: href.view(ws.id), label: "Catalogue" };
  const edges = edgesOf(nodes).length;
  const emptyConcept = doc.kind === "concept" && mode === "canonical" && nodes.length === 0;
  const showConceptForm = emptyConcept && !emptyGraphOpen;
  const saved = saving ? "Enregistrement…" : savedAt ? `Enregistré ${ago(savedAt)} (local)` : "Non enregistré";
  const blocked = checkedDoc.current !== doc || !check?.submittable || checking;
  const yamlBlocked = yaml?.check === null;

  const resumeNotice = resumed && (
    <>
      <Banner
        tone={resumed.base !== info.base_version ? "warn" : "info"}
        title={resumed.base !== info.base_version ? "La version courante a changé depuis ce brouillon" : "Brouillon local repris"}
        action={info.base_version !== null ? (
          <button ref={restartTrigger} type="button" className="btn btn-neutral btn-dense" disabled={restarting} onClick={() => setConfirmRestart(true)}>
            Repartir de la v{info.base_version}
          </button>
        ) : undefined}
      >
        Enregistré {ago(resumed.savedAt)} sur ce poste
        {resumed.base !== info.base_version ? ` à partir de la v${resumed.base ?? "?"} ; la proposition sera comparée à la v${info.base_version}.` : "."}
      </Banner>
      {confirmRestart && <Confirmation title={`Repartir de la v${info.base_version} ?`} action="Supprimer le brouillon"
        description="Le brouillon local et ses modifications seront supprimés."
        returnFocusTo={restartTrigger}
        busy={restarting} onCancel={() => setConfirmRestart(false)} onConfirm={() => void restart()} />}
    </>
  );

  const tools: { id: Tool; label: string; icon: IconName }[] = [
    { id: "select", label: "Sélection", icon: "pointer" },
    { id: "pan", label: "Déplacer la vue", icon: "hand" },
    { id: "edge", label: "Ajouter une arête", icon: "edge" },
  ];

  return (
    <div className="editor-page">
      <header className="editor-head">
        <div className="editor-head-start">
          <a className="editor-back" href={back.href}>
            <Icon name="back" className="icon-sm" />
            {back.label}
          </a>
          <span className="editor-sep" aria-hidden="true">
            /
          </span>
          <h1 ref={heading} tabIndex={-1} className="editor-title">
            <span className="sr-only">{label} :</span> {proposalNumber ? `Révision de la proposition n° ${proposalNumber}` : version !== null ? `v${version} · brouillon` : "brouillon"}
          </h1>
          <span className="editor-chip mono">
            schéma {String(doc.schema_version ?? "?")}{!emptyConcept && ` · ${plural(nodes.length, "nœud")} · ${plural(edges, "arête")}`}
          </span>
          <span className="editor-saved" role="status">
            {saved}
          </span>
        </div>
        {!submitted && (
          <div className="editor-head-end">
            {yaml ? (
              <button type="button" className="btn btn-head" disabled={restarting} aria-disabled={yamlBlocked || undefined} onClick={() => void leaveYaml()}>
                <Icon name="edge" className="icon-sm" />
                Revenir au canevas
              </button>
            ) : (
              <button type="button" className="btn btn-head" disabled={restarting} onClick={() => void enterYaml()}>
                <Icon name="code" className="icon-sm" />
                Éditer en YAML
              </button>
            )}
            <button type="button" className="btn btn-mint" disabled={restarting} aria-disabled={blocked || !!yaml || undefined} onClick={yaml ? undefined : startSubmit}>
              {proposalNumber ? "Envoyer la révision" : "Soumettre la proposition"}
            </button>
          </div>
        )}
      </header>

      <div className="editor-notice" role="status" aria-label="Reprise du brouillon">
        {restarting ? "Reprise en cours : l'édition est suspendue. Patientez jusqu'à la suppression du brouillon." : ""}
      </div>
      {submitted ? (
        <main className="editor-new">
          <div className="editor-new-card">
            <div className="card" role="status">
              <h2>Proposition n° {submitted.id} créée</h2>
              <p>
                {submitted.title} · branche <span className="mono">{submitted.branch}</span>
                {submitted.approvals ? ` · validations ${submitted.approvals.obtained} / ${submitted.approvals.required}` : ""}.
              </p>
              <p className="muted">La proposition attend maintenant ses validateurs.</p>
              <div className="actions">
                <a className="btn btn-primary" href={href.view(ws.id, "propositions")}>
                  Voir les propositions
                </a>
                <a className="btn btn-neutral" href={back.href}>
                  {info.base_version !== null ? "Retour à la fiche" : "Retour au catalogue"}
                </a>
              </div>
            </div>
            <p className="muted" role="status">{notice}</p>
          </div>
        </main>
      ) : yaml ? (
        <main className="editor-yaml" aria-busy={restarting}>
          {resumeNotice}
          {notice && (
            <div className="editor-notice" role="alert">
              <Icon name="alert" className="icon-sm" />
              {notice}
            </div>
          )}
          <Suspense fallback={<p className="bottom-empty muted">Chargement de l'éditeur YAML…</p>}>
            <YamlView initial={yaml.text} label={`YAML de ${label}`} onChange={(value) => {
              if (closedRef.current) return;
              updateYaml((y) => y && { ...y, text: value });
              pendingSave.current = true;
              if (saveTimer.current) clearTimeout(saveTimer.current);
              saveTimer.current = setTimeout(() => flushDraft(), SAVE_DELAY);
            }} />
          </Suspense>
          <BottomPanel
            check={yaml.check ?? { yaml: "", fragments: {}, issues: yaml.issues, columns: {}, submittable: false, status: { schema: false, acyclic: true, cycle: null, compilable: {} } }}
            pending={false}
            tab={tab}
            onTab={setTab}
            node={null}
            dialect={dialect}
            onDialect={setDialect}
            onGo={() => undefined}
          />
        </main>
      ) : (
        <>
          <div className="toolbar" role="toolbar" aria-label={showConceptForm ? "Historique des modifications" : "Outils du canevas"}>
            {!showConceptForm && tools.map((t) => (
              <button
                key={t.id}
                type="button"
                className="tool"
                aria-label={t.label}
                title={t.label}
                aria-pressed={tool === t.id}
                disabled={t.id === "edge" && locked}
                onClick={() => {
                  setTool(t.id);
                  setPending(null);
                }}
              >
                <Icon name={t.icon} className="icon-sm" />
              </button>
            ))}
            {!showConceptForm && <span className="toolbar-sep" aria-hidden="true" />}
            <button type="button" className="tool-text" disabled={session.history.past.length === 0} onClick={() => step("undo")}>
              Annuler
            </button>
            <button type="button" className="tool-text" disabled={session.history.future.length === 0} onClick={() => step("redo")}>
              Rétablir
            </button>
            {showConceptForm && <div className="toolbar-end"><button type="button" className="tool-text" onClick={() => setEmptyGraphOpen(true)}>Ajouter un graphe</button></div>}
            {!showConceptForm && <>
            <span className="toolbar-sep" aria-hidden="true" />
            <button type="button" className="tool-text" onClick={() => commit({ ...session, positions: autoLayout(nodes) })}>
              Disposition automatique
            </button>
            <button type="button" className="tool-text" onClick={() => commit({ ...session, positions: snap(session.positions) })}>
              Aligner
            </button>
            <span className="toolbar-sep" aria-hidden="true" />
            <button
              type="button"
              className="tool-text"
              onClick={() => {
                setTab("problems");
                void runCheck(doc, selected);
              }}
            >
              Valider le graphe
            </button>
            <button type="button" className="tool-text" onClick={() => setTab("sql")}>
              Aperçu SQL ({DIALECTS.find((d) => d.value === dialect)?.label})
            </button>
            <div className="toolbar-end">
              <button type="button" className="tool tool-bordered" aria-label="Zoom arrière" onClick={() => void flow.zoomOut()}>
                −
              </button>
              <span className="zoom mono" aria-label="Zoom">
                {Math.round(zoom * 100)} %
              </span>
              <button type="button" className="tool tool-bordered" aria-label="Zoom avant" onClick={() => void flow.zoomIn()}>
                +
              </button>
              <button type="button" className="tool-text tool-bordered" onClick={() => void flow.fitView({ padding: 0.2, maxZoom: 1 })}>
                Ajuster
              </button>
            </div>
            {emptyConcept && <button type="button" className="tool-text" onClick={() => setEmptyGraphOpen(false)}>Revenir au formulaire</button>}
            </>}
          </div>

          {showConceptForm ? (
            <main className="editor-concept" aria-busy={restarting}>
              <div className="editor-concept-scroll">
                <div className="editor-concept-content">
                  {resumeNotice}
                  {notice && <div className="editor-notice" role="alert">{notice}</div>}
                  <p>Un concept décrit une entité : sa clé et ses attributs. Un graphe est facultatif.</p>
                  <Properties ws={ws} standalone inert={restarting} doc={doc} mode={mode} canonical={canonical} node={null} nodes={nodes} output={output} check={check} vocabulary={info.vocabulary} kpis={kpis} info={info} dispatch={(op) => dispatch(op)} onDuplicate={duplicate} onRemove={removeNode} />
                </div>
              </div>
              <BottomPanel check={check} pending={checking} tab="problems" onTab={setTab} node={null} dialect={dialect} onDialect={setDialect} onGo={goTo} problemsOnly />
            </main>
          ) : <div className="editor-body" aria-busy={restarting}>
            <Palette onAdd={(type) => addNode(type)} disabled={locked} />
            <section className="editor-center" aria-label="Graphe">
              {resumeNotice}
              {notice && (
                <div className="editor-notice" role="alert">
                  <Icon name="alert" className="icon-sm" />
                  {notice}
                  <button type="button" className="icon-button" aria-label="Fermer le message" onClick={() => setNotice(null)}>
                    <Icon name="close" className="icon-xs" />
                  </button>
                </div>
              )}
              {tool === "edge" && (
                <p className="editor-hint" role="status">
                  {pending ? `Arête depuis ${pending} : cliquer le nœud d'arrivée.` : "Cliquer le nœud de départ, puis celui d'arrivée."}
                </p>
              )}
              <Canvas
                inert={restarting}
                nodes={nodes}
                positions={session.positions}
                selected={selected}
                pending={pending}
                output={output}
                variation={variationPoints(mode === "override" && canonical ? canonical : doc)}
                overridden={overriddenIds(doc)}
                locked={locked}
                issues={check?.issues ?? []}
                tool={tool}
                label={`Graphe de ${label}`}
                onSelect={onSelect}
                onMove={move}
                onConnect={(source, target, side) => dispatch({ kind: "connect", source, target, side })}
                onDisconnect={(source, target, side) => dispatch({ kind: "disconnect", source, target, side })}
                onRemove={removeNode}
                onDrop={(type, position) => addNode(type, position)}
              />
              <BottomPanel
                check={check}
                pending={checking}
                tab={tab}
                onTab={setTab}
                node={selected ?? output ?? null}
                dialect={dialect}
                onDialect={setDialect}
                onGo={goTo}
              />
            </section>
            <Properties
              ws={ws}
              inert={restarting}
              doc={doc}
              mode={mode}
              canonical={canonical}
              node={selectedNode}
              nodes={nodes}
              output={output}
              check={check}
              vocabulary={info.vocabulary}
              kpis={kpis}
              info={info}
              dispatch={(op) => dispatch(op)}
              onDuplicate={duplicate}
              onRemove={removeNode}
            />
          </div>}
        </>
      )}

      {submitting && (
        <SubmitDialog
          ws={ws.id}
          document={submitting.document}
          yaml={submitting.yaml}
          baseVersion={info.base_version}
          proposalNumber={proposalNumber}
          initialJustification={submissionText?.text}
          onJustificationChange={(text) => setSubmissionText((previous) => previous ? { ...previous, text } : null)}
          onClose={() => setSubmitting(null)}
          onSubmitted={onSubmitted}
        />
      )}
    </div>
  );
}
