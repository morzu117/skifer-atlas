import { useEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import {
  api,
  ApiError,
  UnreachableError,
  type AdminSaved,
  type AdminState,
  type Governance,
  type GovernanceDomain,
  type GovernanceMember,
  type Levels,
  type RemoteReset,
  type Role,
  type Workspace,
} from "../api";
import { AttachRemote } from "../components/AttachRemote";
import { Banner, RetryAction } from "../components/Banner";
import { Confirmation } from "../components/Confirmation";
import { Field } from "../components/Field";
import { Icon } from "../components/Icon";
import { Select } from "../components/Select";
import { TableWrap } from "../components/TableWrap";
import { entityLabel, ago, plural, slugify } from "../format";
import { explain, type Explained } from "../messages";
import { href, useLeaveGuard } from "../router";

// Administration (guide 10.7, plan 0017) : le référent de l'espace modifie la gouvernance
// sur une copie locale ; « Enregistrer » en fait une proposition sur governance.yaml, que
// le serveur fusionne aussitôt si personne d'autre ne peut la relire (ADR 0008). Aucun
// token ici : les plateformes autorisées ne sont que des noms.

export const ROLES: Record<Role, string> = {
  referent: "Référent",
  validateur: "Validateur",
  contributeur: "Contributeur",
  lecteur: "Lecteur",
};
const ACCOUNT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,38}$/;
const DOMAIN = /^[a-z0-9][a-z0-9-]{1,63}$/;
const NO_REVIEW = "Fusionnée sans revue : aucun autre compte habilité";

/** Référents d'un domaine : ceux qu'il nomme, et les membres référents de ce domaine. */
export function domainReferents(g: Governance, id: string): string[] {
  const domain = g.domains.find((d) => d.id === id);
  const byRole = g.members.filter((m) => m.roles.some((r) => r.role === "referent" && r.domains.includes(id))).map((m) => m.account);
  return [...new Set([...(domain?.referents ?? []), ...byRole])];
}

function domainValidators(g: Governance, id: string): string[] {
  const domain = g.domains.find((d) => d.id === id);
  const byRole = g.members.filter((m) => m.roles.some((r) => r.role === "validateur" && r.domains.includes(id))).map((m) => m.account);
  return [...new Set([...(domain?.validators ?? []), ...byRole])];
}

/** Rôle le plus élevé d'un membre, comme le serveur (`role_of`). */
export function mainRole(g: Governance, m: GovernanceMember): Role {
  const order: Role[] = ["referent", "validateur", "contributeur", "lecteur"];
  const held = new Set<Role>(m.roles.map((r) => r.role));
  if (g.domains.some((d) => d.referents.includes(m.account))) held.add("referent");
  if (g.domains.some((d) => d.validators.includes(m.account))) held.add("validateur");
  return order.find((r) => held.has(r)) ?? "lecteur";
}

function memberDomains(g: Governance, m: GovernanceMember): string {
  if (m.roles.some((r) => r.domains.length === 0 && r.role !== "lecteur")) return "Tout l'espace";
  const ids = new Set([
    ...m.roles.flatMap((r) => r.domains),
    ...g.domains.filter((d) => d.referents.includes(m.account) || d.validators.includes(m.account)).map((d) => d.id),
  ]);
  const labels = g.domains.filter((d) => ids.has(d.id)).map((d) => d.label);
  return labels.length ? labels.join(", ") : "—";
}

const names = (g: Governance, accounts: string[]) => accounts.map((a) => g.members.find((m) => m.account === a)?.name ?? a).join(", ");
const levelsText = (l: Levels) => `canonique ${l.canonical} · déclinaisons ${l.variants}`;

/** Un nombre de validateurs : entier, au moins 1 (brief 5.2). */
function levelError(value: string): string | undefined {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? undefined : "Au moins 1.";
}

/** Modifications non enregistrées, gardées à travers un rattachement (plan 0033). */
type EntityDetails = { id: string; label?: string; perimeter?: string[] };
type Carried = { entitiesRemoved?: string[]; entitiesChanged?: EntityDetails[]; governance: Governance; entitiesAdded: string[]; levels: { canonical: string; variants: string } };

/** Le serveur réécrit l'identité du créateur au rattachement : le brouillon suit, sinon
 * l'enregistrement suivant le remettrait sous l'ancien compte. Même règle que le serveur :
 * jamais deux membres fusionnés. */
function renameAccount(g: Governance, from: string, to: string): Governance {
  if (!from || from === to || !g.members.some((m) => m.account === from) || g.members.some((m) => m.account === to)) return g;
  const swap = (accounts: string[]) => accounts.map((a) => (a === from ? to : a));
  return {
    ...g,
    members: g.members.map((m) => (m.account === from ? { ...m, account: to } : m)),
    domains: g.domains.map((d) => ({ ...d, referents: swap(d.referents), validators: swap(d.validators) })),
  };
}

type Load = { kind: "loading" } | { kind: "ready"; state: AdminState } | { kind: "error"; error: Explained; forbidden: boolean };

export function Administration({
  ws,
  heading,
  onWorkspaceChange,
  onMerged,
}: {
  ws: Workspace;
  heading: RefObject<HTMLHeadingElement>;
  /** Le rattachement change le compte, le rôle et le dépôt de l'espace : la coque les relit. */
  onWorkspaceChange?: (next: Workspace) => void;
  onMerged?: () => void;
}) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [revision, setRevision] = useState(0);
  const [attached, setAttached] = useState<string | null>(null);
  // Le rattachement relit les paramètres, ce qui remonte le formulaire : le brouillon passe ici.
  const [carried, setCarried] = useState<Carried | null>(null);
  // Vrai du rattachement réussi jusqu'à la fin du rechargement : le formulaire, remonté sur la
  // gouvernance relue, perdrait ce qu'on y écrirait entre-temps.
  const [reloading, setReloading] = useState(false);
  // Le rechargement qui suit un rattachement a échoué : l'ancien état reste gelé, avec « Réessayer ».
  // Raison pour laquelle le brouillon n'a pas été repris (voir `Settings`) : le compte déjà
  // présent dans le brouillon, ou une gouvernance qui a changé depuis sa saisie.
  const [discarded, setDiscarded] = useState<string | null>(null);
  const [reloadError, setReloadError] = useState<Explained | null>(null);
  // Réinitialisation du rattachement (plan 0034) : son message survit au remontage du formulaire,
  // et la relecture qui suit un commit d'identité défait n'est pas celle d'un rattachement.
  const [resetNotice, setResetNotice] = useState("");
  const [reloadAfterReset, setReloadAfterReset] = useState(false);
  const [reloadAfterMerge, setReloadAfterMerge] = useState(false);
  // Gardé ici : la fusion relit les paramètres, ce qui remonte le formulaire.
  const [saved, setSaved] = useState<AdminSaved | null>(null);

  // Un brouillon gardé à travers une relecture qui n'a pas remonté le formulaire (empreinte
  // inchangée) n'a pas été consommé : il ne doit pas ressortir à un remontage ultérieur.
  useEffect(() => {
    if (!reloading && carried) setCarried(null);
  }, [reloading, carried]);

  useEffect(() => {
    let alive = true;
    api
      .admin(ws.id)
      .then((state) => {
        if (!alive) return;
        setLoad({ kind: "ready", state });
        setReloading(false);
        setReloadError(null);
      })
      .catch((reason) => {
        if (!alive) return;
        if (reloading) {
          setReloadError(explain(reason)); // le rattachement a réussi : on ne lâche pas le formulaire gelé
          return;
        }
        if (reason instanceof UnreachableError) return;
        setLoad({ kind: "error", error: explain(reason), forbidden: reason instanceof ApiError && reason.status === 403 });
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `reloading` ne relance pas le chargement
  }, [ws.id, revision]);

  return (
    <>
      <div className="main-head">
        <div className="main-title">
          <h1 ref={heading} tabIndex={-1}>
            Administration — {ws.name}
          </h1>
          <span className="muted">Réservée au référent d'annuaire. Les tokens d'accès ne sont jamais gérés ici.</span>
        </div>
      </div>
      {load.kind === "loading" && (
        <p className="muted" role="status">
          Chargement des paramètres…
        </p>
      )}
      {load.kind === "error" && (
        <Banner tone="bad" title={load.forbidden ? "Réservée aux référents de l'espace" : load.error.title} action={!load.forbidden && <RetryAction onRetry={() => setRevision((n) => n + 1)} />}>
          {load.forbidden ? "Seul un référent de l'espace, sans restriction de domaine, modifie ses paramètres." : load.error.text}
        </Banner>
      )}
      {load.kind === "ready" && discarded && (
        <Banner tone="warn" title="Modifications non reprises">
          Vos modifications non enregistrées n'ont pas été reprises : {discarded}. Refaites-les à partir de la gouvernance du dépôt.
        </Banner>
      )}
      {load.kind === "ready" && reloadError && (
        <Banner
          tone="bad"
          title={reloadError.title}
          action={
            <button
              type="button"
              className="btn btn-neutral btn-sm"
              onClick={() => (setReloadError(null), setRevision((n) => n + 1))}
            >
              Réessayer
            </button>
          }
        >
          {reloadAfterMerge ? "La proposition est fusionnée" : reloadAfterReset ? "Le rattachement est réinitialisé" : "Le dépôt est rattaché"}, mais les paramètres n'ont pas pu être relus. {reloadError.text}
        </Banner>
      )}
      {reloading && !reloadError && <p className="muted" role="status">Actualisation des paramètres…</p>}
      {load.kind === "ready" && (
        <Settings
          key={`${load.state.base_digest}|${load.state.repository.url}|${JSON.stringify(load.state.entities)}|${JSON.stringify(load.state.entity_details)}`}
          ws={ws}
          initial={load.state}
          saved={saved}
          setSaved={(result) => (result && setDiscarded(null), setSaved(result))}
          attached={attached}
          carried={carried}
          reloading={reloading}
          onCarried={() => setCarried(null)}
          resetNotice={resetNotice}
          onReset={(message, pending, next) => {
            onWorkspaceChange?.(next); // la coque relit l'espace : plus de bannière, rôle remis
            // Toujours relue, y compris quand il n'y avait « rien à faire » : un essai interrompu
            // après le retour du compte du créateur ne le dit plus, et l'écran garderait l'ancien
            // compte publié. Les modifications non enregistrées suivent, le compte du créateur
            // remis comme au serveur, sauf collision ou gouvernance changée (voir `Settings`).
            setResetNotice(message);
            setDiscarded(pending.discarded);
            setCarried(pending.carried);
            setReloadAfterMerge(false);
            setReloadAfterReset(true);
            setReloading(true);
            setRevision((n) => n + 1);
          }}
          onAttached={(next, pending, conflict) => {
            setDiscarded(conflict ? `le compte ${next.account} figurait déjà dans le brouillon` : null);
            setResetNotice("");
            setReloadAfterMerge(false);
            setReloadAfterReset(false);
            setCarried(pending && { ...pending, governance: renameAccount(pending.governance, ws.account, next.account) });
            setAttached(`Dépôt rattaché : l'espace est publié sur ${next.git_remote}, sous le compte ${next.account}.`);
            setReloading(true);
            onWorkspaceChange?.(next);
            setRevision((n) => n + 1);
          }}
          onMerged={() => { onMerged?.(); setReloadAfterMerge(true); setReloading(true); setRevision((n) => n + 1); }}
          onReload={() => setRevision((n) => n + 1)}
        />
      )}
    </>
  );
}

type Editing = { kind: "domain"; id: string | null } | { kind: "member"; account: string | null } | null;

function Settings({
  ws,
  initial,
  saved,
  setSaved,
  attached,
  carried,
  reloading,
  resetNotice,
  onCarried,
  onAttached,
  onReset,
  onReload,
  onMerged,
}: {
  ws: Workspace;
  initial: AdminState;
  saved: AdminSaved | null;
  setSaved: (saved: AdminSaved | null) => void;
  attached: string | null;
  carried: Carried | null;
  reloading: boolean;
  onCarried: () => void;
  resetNotice: string;
  onAttached: (next: Workspace, pending: Carried | null, conflict: boolean) => void;
  onReset: (message: string, pending: { carried: Carried | null; discarded: string | null }, next: Workspace) => void;
  onReload: () => void;
  onMerged: () => void;
}) {
  const [draft, setDraft] = useState<Governance>(carried?.governance ?? initial.governance);
  const [levels, setLevels] = useState(
    carried?.levels ?? {
      canonical: String(initial.governance.validators_required.canonical),
      variants: String(initial.governance.validators_required.variants),
    },
  );
  useEffect(() => {
    if (carried) onCarried(); // consommé au montage : un enregistrement ultérieur repart du serveur
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [repository, setRepository] = useState(initial.repository);
  const [editing, setEditing] = useState<Editing>(null);
  const [entitiesAdded, setEntitiesAdded] = useState<string[]>(carried?.entitiesAdded ?? []);
  const [entitiesRemoved, setEntitiesRemoved] = useState<string[]>(carried?.entitiesRemoved ?? []);
  const [entitiesChanged, setEntitiesChanged] = useState<EntityDetails[]>(carried?.entitiesChanged ?? []);
  const labels = { ...ws.entity_labels };
  for (const entity of entitiesChanged) {
    if (entity.label) labels[entity.id] = entity.label;
    else delete labels[entity.id];
  }
  const [entityEdit, setEntityEdit] = useState<string | null>(null);
  const [entityName, setEntityLabel] = useState("");
  const [entityPerimeter, setEntityPerimeter] = useState("");
  const lines = entityPerimeter.split("\n").map((line) => line.trim()).filter(Boolean);
  const validCondition = (line: string) => {
    const [column, op, ...rest] = line.split(":");
    const value = rest.join(":").trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(column.trim())) return false;
    if (["is_null", "is_not_null"].includes(op)) return !value;
    if (!["equals", "eq", "=", "not_equals", "ne", "!=", "greater_than", "gt", ">", "less_than", "lt", "<", "greater_than_equal", "gte", ">=", "less_than_equal", "lte", "<=", "in", "not_in", "between", "not_between", "contains", "not_contains", "notcontains", "starts_with", "ends_with", "like", "not_like", "notlike"].includes(op) || !value) return false;
    if (["in", "not_in", "between", "not_between"].includes(op)) {
      const values = value.split(/[,;]/).map((v) => v.trim());
      return values.every(Boolean) && (!["between", "not_between"].includes(op) || values.length === 2);
    }
    return true;
  };
  const perimeterError = lines.some((line) => !validCondition(line)) ? "Condition invalide : utilisez attribut:opérateur:valeur." : undefined;
  const [entityOpen, setEntityOpen] = useState(false);
  const [entityId, setEntityId] = useState("");
  const entities = initial.entities ?? ws.entities;
  const entityError = !entityId ? undefined : !DOMAIN.test(entityId) ? "Utilisez 2 à 64 minuscules, chiffres ou tirets." : entityId === "groupe" ? "Cet identifiant est réservé." : [...entities, ...entitiesAdded].includes(entityId) ? "Cette entité existe déjà." : undefined;
  const [busy, setBusy] = useState(false);
  // Pendant la requête de rattachement, le reste du formulaire est gelé : le brouillon que
  // `onAttached` conserve doit être celui d'où la requête est partie.
  const [attaching, setAttaching] = useState(false);
  const [failure, setFailure] = useState<{ error: Explained; issues: string[]; stale: boolean } | null>(null);

  const levelErrors = { canonical: levelError(levels.canonical), variants: levelError(levels.variants) };
  const proposed: Governance = {
    ...draft,
    validators_required: { canonical: Number(levels.canonical), variants: Number(levels.variants) },
  };
  const dirty = JSON.stringify(proposed) !== JSON.stringify(initial.governance) || entitiesAdded.length > 0 || entitiesChanged.length > 0 || entitiesRemoved.length > 0;
  // Quitter l'Administration avec un brouillon que personne n'a enregistré le perdrait : on
  // demande d'abord (ADR 0043). Une fois la proposition créée, le brouillon vit dans le dépôt.
  const [leaving, setLeaving] = useState<string | null>(null);
  const leaveOrigin = useRef<HTMLElement | null>(null);
  // Un formulaire de domaine ou de membre ouvert et modifié, pas encore appliqué, compte aussi.
  const [formEdited, setFormEdited] = useState(false);
  useEffect(() => {
    if (editing === null) setFormEdited(false);
  }, [editing]);
  // Instantané soumis à la dernière requête réussie : une modification faite pendant l'attente de
  // la réponse n'est pas dans la proposition créée, et `saved` ne doit pas la couvrir.
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const proposedKey = JSON.stringify([proposed, entitiesAdded, entitiesChanged, entitiesRemoved]);
  const current = saved !== null && savedKey === proposedKey;
  const unsaved = (dirty && !current) || formEdited || ((entityOpen || entityEdit !== null) && Boolean(entityId || entityName || entityPerimeter));
  const leave = useLeaveGuard(unsaved, (to, origin) => {
    leaveOrigin.current = origin;
    setLeaving(to);
  });
  useEffect(() => {
    if (!unsaved) setLeaving(null); // brouillon annulé ou enregistré pendant la question
  }, [unsaved]);
  const referents = draft.members.filter((m) => m.roles.some((r) => r.role === "referent" && r.domains.length === 0)).length;
  const alone = initial.single_referent;
  // Sans dépôt distant, l'enregistrement (une proposition) échouerait : on rattache d'abord.
  const local = !repository.url;

  function change(next: Governance) {
    setDraft(next);
    setSaved(null);
    setFailure(null);
  }

  function cancel() {
    setDraft(initial.governance);
    setLevels({ canonical: String(initial.governance.validators_required.canonical), variants: String(initial.governance.validators_required.variants) });
    setEditing(null);
    setEntitiesAdded([]);
    setEntitiesChanged([]);
    setEntitiesRemoved([]);
    setEntityEdit(null);
    setEntityLabel("");
    setEntityPerimeter("");
    setEntityOpen(false);
    setEntityId("");
    setFailure(null);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    try {
      const submitted = proposedKey;
      const result = await api.saveGovernance(ws.id, proposed, initial.base_digest, entitiesAdded, entitiesChanged, entitiesRemoved);
      setSavedKey(submitted);
      setSaved(result);
      if (result.merged) onMerged();
    } catch (reason) {
      const issues = reason instanceof ApiError ? (reason.issues as { message?: string }[]).map((i) => i.message ?? "").filter(Boolean) : [];
      setFailure({ error: explain(reason), issues, stale: reason instanceof ApiError && reason.code === "stale_base" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="admin" onSubmit={(event) => void save(event)} noValidate>
      {local && (
        <Banner tone="info" title="Cet espace n'a pas encore de dépôt distant">
          Rattachez-lui un dépôt vide dans « Dépôt Git de l'espace » : les paramètres, les plateformes autorisées et les propositions passent par ce dépôt.
        </Banner>
      )}
      {alone && (
        <Banner tone="warn" title="Vous êtes le seul référent de l'espace">
          Vos modifications de la gouvernance sont fusionnées sans revue, avec la mention « {NO_REVIEW} ». Un deuxième référent, ajouté
          dans Utilisateurs et rôles, les fera relire.
        </Banner>
      )}
      <fieldset className="admin-frozen" disabled={attaching || reloading}>
        <div className="admin-grid">
          <Section title="Entités" id="admin-entities" action={!entityOpen && entityEdit === null && editing === null && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEntityOpen(true)}>+ Entité</button>}>
            <ul className="admin-list">
              {[...entities, ...entitiesAdded].map((entity) => {
                const detail = entitiesChanged.find((item) => item.id === entity) ?? initial.entity_details?.find((item) => item.id === entity);
                const removed = entitiesRemoved.includes(entity);
                const refs = (initial.in_use?.[entity] ?? []).filter((ref) => ref.kind !== "member");
                const members = draft.members.filter((member) => member.entity === entity).map((member) => `membre ${member.name}`);
                const descriptions = [...refs.map((ref) => ref.kind === "variant" ? `déclinaison ${ref.label}` : ref.kind === "access_point" ? `point d'accès ${ref.label}` : `proposition n° ${ref.id}`), ...members, ...(initial.proposals_unknown ? ["propositions inaccessibles"] : [])];
                return <li key={entity}><span style={removed ? { textDecoration: "line-through" } : undefined}><code>{entity}</code>{detail?.label && <> · {detail.label}</>}</span>{removed ? <> <span className="badge">Retirée</span> <button type="button" className="btn btn-neutral btn-sm" onClick={() => setEntitiesRemoved((items) => items.filter((item) => item !== entity))}>Annuler</button></> : <>{entitiesAdded.includes(entity) && <> <span className="badge">Nouvelle</span> <button type="button" className="btn btn-neutral btn-sm" onClick={() => { setEntitiesAdded((items) => items.filter((item) => item !== entity)); setEntitiesChanged((items) => items.filter((item) => item.id !== entity)); }}>Annuler</button></>} <button type="button" className="btn btn-neutral btn-sm" aria-label={`Modifier l'entité ${entity}`} onClick={() => { setEntityEdit(entity); setEntityOpen(false); setEntityLabel(detail?.label ?? ""); setEntityPerimeter((detail?.perimeter ?? []).join("\n")); }}>Modifier</button>{!entitiesAdded.includes(entity) && <> <button type="button" className="btn btn-neutral btn-sm" aria-label={`Retirer l'entité ${entity}`} aria-describedby={descriptions.length > 0 ? `entity-use-${entity}` : undefined} disabled={descriptions.length > 0} onClick={() => { setEntitiesChanged((items) => items.filter((item) => item.id !== entity)); setEntitiesRemoved((items) => [...items, entity]); }}>Retirer</button>{descriptions.length > 0 && <div id={`entity-use-${entity}`}>Utilisée par : {descriptions.join(", ")}</div>}</>}</>}</li>;
              })}
            </ul>
            {(entityOpen || entityEdit !== null) && <div className="admin-subform">
              {entityOpen && <Field label="Identifiant de l'entité" id="entity-id" hint="Minuscules, chiffres et tirets, ex. nordis-de." error={entityError}><input value={entityId} onChange={(event) => setEntityId(event.target.value)} /></Field>}
              <Field label="Nom lisible" id="entity-label"><input value={entityName} onChange={(event) => setEntityLabel(event.target.value)} /></Field>
              <Field label="Périmètre" id="entity-perimeter" hint="Une condition par ligne : attribut:opérateur:valeur, ex. entite:equals:DE. Opérateurs : equals, not_equals, in, not_in, between, not_between, greater_than, less_than, contains, like, is_null…" error={perimeterError}><textarea value={entityPerimeter} onChange={(event) => setEntityPerimeter(event.target.value)} /></Field>
              <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(perimeterError) || (entityOpen && (!entityId || Boolean(entityError)))} onClick={() => {
                const id = entityEdit ?? entityId;
                if (entityOpen) setEntitiesAdded((items) => [...items, id]);
                const detail: EntityDetails = { id, ...(entityName.trim() ? { label: entityName.trim() } : {}), ...(lines.length ? { perimeter: lines } : {}) };
                const original = initial.entity_details?.find((item) => item.id === id) ?? { id };
                const changed = JSON.stringify(detail) !== JSON.stringify(original);
                setEntitiesChanged((items) => [...items.filter((item) => item.id !== id), ...(changed ? [detail] : [])]);
                setEntityId(""); setEntityLabel(""); setEntityPerimeter(""); setEntityEdit(null); setEntityOpen(false); setSaved(null);
              }}>{entityOpen ? "Ajouter" : "Appliquer"}</button>
              <button type="button" className="btn btn-neutral btn-sm" onClick={() => { setEntityId(""); setEntityLabel(""); setEntityPerimeter(""); setEntityEdit(null); setEntityOpen(false); }}>Annuler</button>
            </div>}
          </Section>
          <Section title="Domaines métier" id="admin-domains" action={editing === null && <AddButton label="Domaine" onClick={() => setEditing({ kind: "domain", id: null })} />}>
            <ul className="admin-list">
              {draft.domains.map((d) =>
                editing?.kind === "domain" && editing.id === d.id ? (
                  <li key={d.id}>
                    <DomainForm
                      g={draft}
                      domain={d}
                      documents={initial.document_counts[d.id] ?? 0}
                      onApply={(next) => (change(replaceDomain(draft, d.id, next)), setEditing(null))}
                      onRemove={() => (change(withoutDomain(draft, d.id)), setEditing(null))}
                      onCancel={() => setEditing(null)}
                      onEdited={setFormEdited}
                    />
                  </li>
                ) : (
                  <li key={d.id} className="admin-row">
                    <DomainSummary g={draft} domain={d} kpis={initial.kpi_counts[d.id] ?? 0} />
                    {editing === null && (
                      <button type="button" className="btn btn-neutral btn-sm" aria-label={`Modifier le domaine ${d.label}`} onClick={() => setEditing({ kind: "domain", id: d.id })}>
                        Modifier
                      </button>
                    )}
                  </li>
                ),
              )}
              {editing?.kind === "domain" && editing.id === null && (
                <li>
                  <DomainForm g={draft} domain={null} onApply={(next) => (change({ ...draft, domains: [...draft.domains, next] }), setEditing(null))} onCancel={() => setEditing(null)} onEdited={setFormEdited} />
                </li>
              )}
            </ul>
            <span className="field-hint">Le canonique reste unique dans l'espace : un domaine organise, il ne cloisonne pas.</span>
          </Section>

          <Section title="Validateurs requis" id="admin-validators">
            <div className="admin-pair">
              <Field label="Canonique (min 1)" id="admin-canonical" error={levelErrors.canonical}>
                <input type="number" min={1} step={1} value={levels.canonical} onChange={(e) => (setLevels({ ...levels, canonical: e.target.value }), setSaved(null))} />
              </Field>
              <Field label="Déclinaisons (min 1)" id="admin-variants" error={levelErrors.variants}>
                <input type="number" min={1} step={1} value={levels.variants} onChange={(e) => (setLevels({ ...levels, variants: e.target.value }), setSaved(null))} />
              </Field>
            </div>
            <div className="admin-overrides">
              <span className="muted">Surcharges par domaine</span>
              {draft.domains.filter((d) => d.validators_required).length === 0 ? (
                <span className="field-hint">Aucune : « Modifier » sur un domaine pour en définir une.</span>
              ) : (
                <ul className="admin-list">
                  {draft.domains
                    .filter((d) => d.validators_required)
                    .map((d) => (
                      <li key={d.id} className="admin-override">
                        <strong>{d.label}</strong>
                        <span>{levelsText(d.validators_required!)}</span>
                      </li>
                    ))}
                </ul>
              )}
            </div>
            <span className="field-hint">Une surcharge hors des points déclarés exige toujours le nombre canonique.</span>
          </Section>

          <Section title="Utilisateurs et rôles" id="admin-members" action={editing === null && <AddButton label="Inviter" onClick={() => setEditing({ kind: "member", account: null })} />}>
            {editing?.kind === "member" ? (
              <MemberForm
                g={draft}
                ws={{ ...ws, entities: [...entities.filter((entity) => !entitiesRemoved.includes(entity)), ...entitiesAdded], entity_labels: labels }}
                member={editing.account === null ? null : (draft.members.find((m) => m.account === editing.account) ?? null)}
                onApply={(next) => {
                  const members = editing.account === null ? [...draft.members, next] : draft.members.map((m) => (m.account === editing.account ? next : m));
                  change({ ...draft, members });
                  setEditing(null);
                }}
                onRemove={(account) => (change(withoutMember(draft, account)), setEditing(null))}
                onCancel={() => setEditing(null)}
                onEdited={setFormEdited}
              />
            ) : (
              <TableWrap label="Tableau : Utilisateurs et rôles">
                <table className="table table-dense admin-table" aria-label="Utilisateurs et rôles">
                  <thead>
                    <tr>
                      <th scope="col">Nom</th>
                      <th scope="col">Entité</th>
                      <th scope="col">Rôle</th>
                      <th scope="col">Domaines</th>
                      <th scope="col">
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {draft.members.map((m) => (
                      <tr key={m.account}>
                        <td>
                          <strong>{m.name}</strong>
                          <span className="admin-sub mono">{m.account}</span>
                        </td>
                        <td>{entityLabel({ entity_labels: labels }, m.entity)}</td>
                        <td>{ROLES[mainRole(draft, m)]}</td>
                        <td>{memberDomains(draft, m)}</td>
                        <td>
                          {editing === null && (
                            <button type="button" className="link-button" aria-label={`Modifier ${m.name}`} onClick={() => setEditing({ kind: "member", account: m.account })}>
                              Modifier
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </Section>

          <div className="admin-stack">
            <Section title="Dépôt Git de l'espace" id="admin-repository">
              <Repository
                ws={ws}
                repository={repository}
                attached={attached}
                onPending={setAttaching}
                resetNotice={resetNotice}
                onReset={(result, message, next) => {
                  // La gouvernance est relue ; le brouillon la suit, jamais en silence :
                  // - le serveur a remis le compte local : il remplace le compte publié dans le brouillon ;
                  // - rien à renommer (origin retiré seul, « rien à faire ») : le brouillon est gardé tel quel ;
                  // - rien n'est repris, avec la bannière, dans deux cas seulement : le compte local figure
                  //   déjà dans le brouillon (ajouté à la main : fusionner deux membres ferait perdre ses
                  //   rôles au créateur), ou l'écran avait lu une gouvernance sans lui sans qu'on sache quel
                  //   compte publié remettre (essai précédent interrompu après le retour du compte).
                  const absent = !initial.governance.members.some((m) => m.account === ws.account);
                  const conflict = dirty && absent && draft.members.some((m) => m.account === ws.account);
                  const unknown = dirty && absent && !result.identity_reverted;
                  const reason = conflict
                    ? `le compte ${ws.account} figurait déjà dans le brouillon`
                    : unknown ? "la gouvernance du dépôt a changé depuis leur saisie" : null;
                  onReset(message, {
                    discarded: reason,
                    carried: dirty && !reason
                      ? { governance: result.identity_reverted ? renameAccount(draft, result.reverted_account ?? "", ws.account) : draft, levels, entitiesAdded, entitiesChanged, entitiesRemoved }
                      : null,
                  }, next);
                }}
                blocked={editing !== null || entityOpen || entityEdit !== null ? "Validez ou annulez la modification en cours avant de rattacher le dépôt." : undefined}
                onAttached={(next) => {
                  // Le serveur renomme le créateur, sauf si le login GitHub est déjà membre. S'il ne l'était
                  // pas avant et que le brouillon l'a ajouté, rejouer le renommage ou fusionner les rôles
                  // ferait perdre l'administration au créateur : le brouillon n'est pas repris.
                  const conflict = dirty && next.account !== ws.account && !initial.governance.members.some((m) => m.account === next.account) && draft.members.some((m) => m.account === next.account);
                  onAttached(next, dirty && !conflict ? { governance: draft, levels, entitiesAdded, entitiesChanged, entitiesRemoved } : null, conflict);
                }}
                codeOwners={referents >= 2}
                onSynced={(next) => {
                  setRepository(next);
                  if (!dirty) onReload(); // relit la gouvernance si rien n'est en cours
                }}
              />
            </Section>
            <Section title="Plateformes autorisées" id="admin-platforms">
              <fieldset className="admin-platforms">
                <legend className="sr-only">Plateformes autorisées</legend>
                {initial.platforms.map((p) => {
                  const checked = draft.allowed_platforms.includes(p.id);
                  return (
                    <div key={p.id} className="admin-platform">
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={checked}
                          aria-describedby={`platform-${p.id}-auth`}
                          onChange={() =>
                            change({
                              ...draft,
                              allowed_platforms: checked
                                ? draft.allowed_platforms.filter((id) => id !== p.id)
                                : [...draft.allowed_platforms, p.id].sort((a, b) => order(initial, a) - order(initial, b)),
                            })
                          }
                        />
                        {p.label}
                      </label>
                      <span id={`platform-${p.id}-auth`} className="muted">
                        {p.auth}
                      </span>
                    </div>
                  );
                })}
              </fieldset>
              <span className="field-hint">Les tokens restent dans le coffre personnel de chaque utilisateur.</span>
            </Section>
          </div>
        </div>
      </fieldset>

      {failure && (
        <Banner
          tone="bad"
          title={failure.error.title}
          action={
            failure.stale ? (
              <button type="button" className="btn btn-neutral btn-sm" onClick={onReload}>
                Relire les paramètres
              </button>
            ) : undefined
          }
        >
          {failure.error.text}
          {failure.issues.length > 0 && (
            <ul className="admin-issues">
              {failure.issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
        </Banner>
      )}
      {saved && !reloading && (
        <p className="tone-ok admin-saved" role="status">
          {saved.merged ? `Paramètres enregistrés : proposition n° ${saved.id} fusionnée sans revue.` : `Proposition n° ${saved.id} ouverte : elle attend la revue d'un autre référent.`}{" "}
          <a href={href.view(ws.id, "propositions", { n: String(saved.id), status: saved.merged ? "merged" : "open", domain: "tous" })}>Voir la proposition</a>
          {dirty && !current && " Les modifications faites depuis l'envoi ne sont pas enregistrées : enregistrez-les à nouveau."}
        </p>
      )}
      {leaving !== null && unsaved && (
        <Confirmation
          title="Quitter l'Administration ?"
          action="Quitter sans enregistrer"
          description="Les modifications de la gouvernance n'ont pas été enregistrées : elles seront perdues si vous quittez cet écran."
          returnFocusTo={leaveOrigin}
          onCancel={() => setLeaving(null)}
          onConfirm={() => leave(leaving)}
        />
      )}
      <div className="admin-actions">
        {editing !== null && <span className="field-hint">Appliquez ou annulez la modification en cours.</span>}
        {local && <span className="field-hint">Rattachez d'abord un dépôt distant pour enregistrer.</span>}
        <button type="button" className="btn btn-neutral" disabled={!dirty || busy || attaching || reloading} onClick={cancel}>
          Annuler
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={local || !dirty || busy || attaching || reloading || editing !== null || entityOpen || entityEdit !== null || current || Boolean(levelErrors.canonical || levelErrors.variants)}
        >
          {alone ? "Enregistrer et fusionner" : "Enregistrer et créer la proposition"}
        </button>
      </div>
    </form>
  );
}

const order = (state: AdminState, id: string) => {
  const found = state.platforms.findIndex((p) => p.id === id);
  return found < 0 ? state.platforms.length : found;
};


function replaceDomain(g: Governance, id: string, next: GovernanceDomain): Governance {
  return { ...g, domains: g.domains.map((d) => (d.id === id ? next : d)) };
}

/** Retire un membre, et son nom des référents et validateurs des domaines. */
export function withoutMember(g: Governance, account: string): Governance {
  return {
    ...g,
    members: g.members.filter((m) => m.account !== account),
    domains: g.domains.map((d) => ({ ...d, referents: d.referents.filter((a) => a !== account), validators: d.validators.filter((a) => a !== account) })),
  };
}

/** Retire un domaine. Un rôle limité à ce seul domaine disparaît : il ne s'élargit jamais à
 *  tout l'espace (une liste de domaines vide veut dire « tout l'espace »). Un membre sans
 *  rôle restant devient lecteur. */
export function withoutDomain(g: Governance, id: string): Governance {
  return {
    ...g,
    domains: g.domains.filter((d) => d.id !== id),
    members: g.members.map((m) => {
      if (!m.roles.some((r) => r.domains.includes(id))) return m;
      const roles = m.roles.flatMap((r) => {
        if (!r.domains.includes(id)) return [r];
        const domains = r.domains.filter((x) => x !== id);
        return domains.length > 0 ? [{ ...r, domains }] : [];
      });
      return { ...m, roles: roles.length > 0 ? roles : [{ role: "lecteur" as Role, domains: [] }] };
    }),
  };
}

const isSpaceReferent = (m: GovernanceMember) => m.roles.some((r) => r.role === "referent" && r.domains.length === 0);

function Section({ title, id, action, children }: { title: string; id: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="card admin-section" aria-labelledby={id}>
      <div className="card-head">
        <h2 id={id} className="section-label">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="btn btn-secondary btn-sm" onClick={onClick}>
      <Icon name="plus" className="icon-sm" />
      {label}
    </button>
  );
}

function DomainSummary({ g, domain, kpis }: { g: Governance; domain: GovernanceDomain; kpis: number }) {
  const referents = domainReferents(g, domain.id);
  const validators = domainValidators(g, domain.id).length;
  return (
    <>
      <strong>{domain.label}</strong>
      {referents.length === 0 ? (
        <span className="tone-warn admin-warn">
          <Icon name="alert" className="icon-sm" />
          Aucun référent · {plural(kpis, "KPI", "KPI")}
        </span>
      ) : (
        <span className="muted">
          {referents.length > 1 ? "Référents" : "Référent"} {names(g, referents)} · {plural(validators, "validateur")} · {plural(kpis, "KPI", "KPI")}
        </span>
      )}
    </>
  );
}

/** Cases à cocher parmi les membres de l'espace. */
function Members({ legend, g, value, onChange }: { legend: string; g: Governance; value: string[]; onChange: (next: string[]) => void }) {
  return (
    <fieldset className="admin-checks">
      <legend>{legend}</legend>
      <div className="checks">
        {g.members.map((m) => (
          <label key={m.account} className="check">
            <input
              type="checkbox"
              checked={value.includes(m.account)}
              onChange={(e) => onChange(e.target.checked ? [...value, m.account] : value.filter((a) => a !== m.account))}
            />
            {m.name}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Dit à `Settings` si le formulaire d'un domaine ou d'un membre a été modifié depuis son ouverture :
 * sa saisie vit dans le formulaire jusqu'à « Appliquer », hors du brouillon (`draft`). */
function useReportEdited(snapshot: unknown, onEdited?: (edited: boolean) => void) {
  const opened = useRef(JSON.stringify(snapshot));
  const edited = JSON.stringify(snapshot) !== opened.current;
  useEffect(() => {
    onEdited?.(edited);
  }, [edited, onEdited]);
}

function DomainForm({
  g,
  domain,
  documents = 0,
  onApply,
  onRemove,
  onCancel,
  onEdited,
}: {
  g: Governance;
  domain: GovernanceDomain | null;
  documents?: number;
  onApply: (next: GovernanceDomain) => void;
  onRemove?: () => void;
  onCancel: () => void;
  onEdited?: (edited: boolean) => void;
}) {
  const [label, setLabel] = useState(domain?.label ?? "");
  const [id, setId] = useState(domain?.id ?? "");
  const [idTouched, setIdTouched] = useState(false);
  const [referents, setReferents] = useState(domain?.referents ?? []);
  const [validators, setValidators] = useState(domain?.validators ?? []);
  const [override, setOverride] = useState(domain?.validators_required !== null && domain?.validators_required !== undefined);
  const [levels, setLevels] = useState({
    canonical: String(domain?.validators_required?.canonical ?? g.validators_required.canonical),
    variants: String(domain?.validators_required?.variants ?? g.validators_required.variants),
  });
  const [submitted, setSubmitted] = useState(false);
  const effectiveId = domain ? domain.id : idTouched ? id : slugify(label);
  useReportEdited({ label, effectiveId, referents, validators, override, levels }, onEdited);
  const prefix = domain ? `domain-${domain.id}` : "domain-new";

  const errors = {
    label: label.trim() ? undefined : "Le libellé est requis.",
    id: domain
      ? undefined
      : !DOMAIN.test(effectiveId)
        ? "Minuscules, chiffres et tirets, 2 caractères au moins."
        : g.domains.some((d) => d.id === effectiveId)
          ? "Un domaine porte déjà cet identifiant."
          : undefined,
    canonical: override ? levelError(levels.canonical) : undefined,
    variants: override ? levelError(levels.variants) : undefined,
  };
  const valid = Object.values(errors).every((e) => !e);

  function apply() {
    setSubmitted(true);
    if (!valid) return;
    onApply({
      id: effectiveId,
      label: label.trim(),
      referents,
      validators,
      validators_required: override ? { canonical: Number(levels.canonical), variants: Number(levels.variants) } : null,
    });
  }

  const shown = (error: string | undefined) => (submitted ? error : undefined);
  return (
    <div className="admin-subform" role="group" aria-label={domain ? `Domaine ${domain.label}` : "Nouveau domaine"}>
      <Field label="Libellé" id={`${prefix}-label`} required error={shown(errors.label)}>
        <input value={label} onChange={(e) => setLabel(e.target.value)} />
      </Field>
      {domain ? (
        <span className="field-hint">
          Identifiant <span className="mono">{domain.id}</span> : il ne change pas, les documents y font référence.
        </span>
      ) : (
        <Field label="Identifiant" id={`${prefix}-id`} required error={shown(errors.id)} hint="Ne change plus ensuite : les documents y font référence.">
          <input
            className="mono"
            value={effectiveId}
            onChange={(e) => {
              setIdTouched(true);
              setId(e.target.value);
            }}
          />
        </Field>
      )}
      <Members legend="Référents" g={g} value={referents} onChange={setReferents} />
      <Members legend="Validateurs" g={g} value={validators} onChange={setValidators} />
      <label className="check">
        <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} />
        Nombre de validateurs propre au domaine
      </label>
      {override && (
        <div className="admin-pair">
          <Field label="Canonique (min 1)" id={`${prefix}-canonical`} error={shown(errors.canonical)}>
            <input type="number" min={1} step={1} value={levels.canonical} onChange={(e) => setLevels({ ...levels, canonical: e.target.value })} />
          </Field>
          <Field label="Déclinaisons (min 1)" id={`${prefix}-variants`} error={shown(errors.variants)}>
            <input type="number" min={1} step={1} value={levels.variants} onChange={(e) => setLevels({ ...levels, variants: e.target.value })} />
          </Field>
        </div>
      )}
      <div className="admin-subform-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={apply}>
          {domain ? "Appliquer" : "Ajouter le domaine"}
        </button>
        <button type="button" className="btn btn-neutral btn-sm" onClick={onCancel}>
          Annuler
        </button>
        {domain && onRemove && (
          <button type="button" className="btn btn-danger btn-sm" disabled={documents > 0} aria-describedby={`${prefix}-remove-hint`} onClick={onRemove}>
            Retirer le domaine
          </button>
        )}
      </div>
      {domain && onRemove && (
        <span id={`${prefix}-remove-hint`} className="field-hint">
          {documents > 0
            ? `${plural(documents, "document rattaché", "documents rattachés")} : les rattacher à un autre domaine avant de le retirer.`
            : "Les rôles limités à ce domaine sont retirés à leurs membres."}
        </span>
      )}
    </div>
  );
}

function MemberForm({
  g,
  ws,
  member,
  onApply,
  onRemove,
  onCancel,
  onEdited,
}: {
  g: Governance;
  ws: Workspace;
  member: GovernanceMember | null;
  onApply: (next: GovernanceMember) => void;
  onRemove: (account: string) => void;
  onCancel: () => void;
  onEdited?: (edited: boolean) => void;
}) {
  const [name, setName] = useState(member?.name ?? "");
  const [account, setAccount] = useState(member?.account ?? "");
  const [entity, setEntity] = useState(member?.entity ?? "groupe");
  const [roles, setRoles] = useState<{ role: Role; domains: string[] }[]>(
    member && member.roles.length > 0 ? member.roles.map((r) => ({ role: r.role, domains: [...r.domains] })) : [{ role: "contributeur", domains: [] }],
  );
  const [submitted, setSubmitted] = useState(false);
  useReportEdited({ name, account, entity, roles }, onEdited);
  const entities = [...new Set(["groupe", ...ws.entities, ...(member?.entity ? [member.entity] : [])])];
  const prefix = member ? `member-${member.account}` : "member-new";
  const several = roles.length > 1;
  // Dernier référent de l'espace : le retirer laisserait l'espace sans administration.
  const lastReferent = member !== null && isSpaceReferent(member) && g.members.filter(isSpaceReferent).length === 1;

  const errors = {
    name: name.trim() ? undefined : "Le nom est requis.",
    account: member
      ? undefined
      : !ACCOUNT.test(account.trim())
        ? "Le compte de la personne sur l'hébergeur (lettres, chiffres, . _ -)."
        : g.members.some((m) => m.account === account.trim())
          ? "Ce compte est déjà membre de l'espace."
          : undefined,
  };
  const roleErrors = roles.map((r, i) => (roles.findIndex((o) => o.role === r.role) < i ? "Ce rôle figure déjà : regroupez ses domaines." : undefined));

  function setRole(index: number, next: { role: Role; domains: string[] }) {
    setRoles(roles.map((r, i) => (i === index ? next : r)));
  }

  function apply() {
    setSubmitted(true);
    if (errors.name || errors.account || roleErrors.some(Boolean)) return;
    onApply({
      account: member?.account ?? account.trim(),
      name: name.trim(),
      entity: entity || null,
      roles: roles.map((r) => ({ role: r.role, domains: r.role === "lecteur" ? [] : r.domains })),
    });
  }

  const shown = (error: string | undefined) => (submitted ? error : undefined);
  return (
    <div className="admin-subform" role="group" aria-label={member ? `Membre ${member.name}` : "Nouveau membre"}>
      <Field label="Nom" id={`${prefix}-name`} required error={shown(errors.name)}>
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {member ? (
        <span className="field-hint">
          Compte <span className="mono">{member.account}</span>
        </span>
      ) : (
        <Field label="Compte sur l'hébergeur Git" id={`${prefix}-account`} required error={shown(errors.account)}>
          <input className="mono" autoComplete="off" spellCheck={false} value={account} onChange={(e) => setAccount(e.target.value)} />
        </Field>
      )}
      <Field label="Entité" id={`${prefix}-entity`}>
        <Select value={entity} onChange={(e) => setEntity(e.target.value)}>
          {entities.map((e) => (
            <option key={e} value={e}>
              {entityLabel(ws, e)}
            </option>
          ))}
        </Select>
      </Field>
      {roles.map((r, index) => {
        const label = several ? `Rôle ${index + 1}` : "Rôle";
        return (
          <div key={index} className="admin-role" role="group" aria-label={label}>
            <Field label={label} id={`${prefix}-role-${index}`} error={shown(roleErrors[index])}>
              <Select value={r.role} onChange={(e) => setRole(index, { ...r, role: e.target.value as Role })}>
                {(Object.keys(ROLES) as Role[]).map((role) => (
                  <option key={role} value={role}>
                    {ROLES[role]}
                  </option>
                ))}
              </Select>
            </Field>
            {r.role !== "lecteur" && (
              <fieldset className="admin-checks">
                <legend>{several ? `Domaines du rôle ${index + 1} (aucun : tout l'espace)` : "Domaines (aucun : tout l'espace)"}</legend>
                <div className="checks">
                  {g.domains.map((d) => (
                    <label key={d.id} className="check">
                      <input
                        type="checkbox"
                        checked={r.domains.includes(d.id)}
                        onChange={(e) => setRole(index, { ...r, domains: e.target.checked ? [...r.domains, d.id] : r.domains.filter((x) => x !== d.id) })}
                      />
                      {d.label}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
            {several && (
              <button type="button" className="link-button" onClick={() => setRoles(roles.filter((_, i) => i !== index))}>
                Retirer le rôle {index + 1}
              </button>
            )}
          </div>
        );
      })}
      {roles.length < Object.keys(ROLES).length && (
        <button type="button" className="link-button" onClick={() => setRoles([...roles, { role: (Object.keys(ROLES) as Role[]).find((x) => !roles.some((r) => r.role === x)) ?? "lecteur", domains: [] }])}>
          + Ajouter un rôle
        </button>
      )}
      {!member && <span className="field-hint">Atlas ajoute la personne à governance.yaml ; l'accès au dépôt se donne sur l'hébergeur.</span>}
      <div className="admin-subform-actions">
        <button type="button" className="btn btn-secondary btn-sm" onClick={apply}>
          {member ? "Appliquer" : "Ajouter le membre"}
        </button>
        <button type="button" className="btn btn-neutral btn-sm" onClick={onCancel}>
          Annuler
        </button>
        {member && (
          <button type="button" className="btn btn-danger btn-sm" disabled={lastReferent} aria-describedby={`${prefix}-remove-hint`} onClick={() => onRemove(member.account)}>
            Retirer de l'espace
          </button>
        )}
      </div>
      {member && (
        <span id={`${prefix}-remove-hint`} className="field-hint">
          {lastReferent
            ? "Seul référent de l'espace : nommez-en un autre avant de le retirer."
            : member.account === ws.account
              ? "Vous retirer vous ôtera l'administration de l'espace une fois la proposition fusionnée."
              : "L'accès au dépôt se retire sur l'hébergeur."}
        </span>
      )}
    </div>
  );
}

function Repository({
  ws,
  repository,
  attached,
  blocked,
  resetNotice,
  onPending,
  onAttached,
  onReset,
  codeOwners,
  onSynced,
}: {
  ws: Workspace;
  repository: AdminState["repository"];
  attached: string | null;
  blocked?: string;
  resetNotice?: string;
  onPending?: (pending: boolean) => void;
  onAttached: (next: Workspace) => void;
  onReset: (result: RemoteReset, message: string, workspace: Workspace) => void;
  codeOwners: boolean;
  onSynced: (next: AdminState["repository"]) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "bad" | "warn" } | null>(null);

  async function sync() {
    setBusy(true);
    setMessage(null);
    try {
      const result = await api.sync(ws.id);
      // Tous les avertissements : « taguée au sync » et « tags restés sur ce poste » vont ensemble.
      const warning = result.warnings.map((w) => w.message).join(" ");
      setMessage(
        warning
          ? { text: warning, tone: "warn" }
          : { text: result.reindexed ? "Synchronisé · index reconstruit." : "Déjà à jour avec le dépôt distant.", tone: "ok" },
      );
      onSynced({ ...repository, synced_at: result.synced_at, index_fresh: result.index_fresh });
    } catch (reason) {
      // Le titre porte la cause (« Le dépôt local a divergé du dépôt distant ») ; le texte
      // seul ne dit que la conduite à tenir.
      const { title, text } = explain(reason);
      setMessage({ text: `${title}. ${text}`, tone: "bad" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <dl className="facts admin-facts">
        <div>
          <dt>URL</dt>
          <dd className="mono">{repository.url || "Pas encore de dépôt distant"}</dd>
        </div>
        <div>
          <dt>Branche principale</dt>
          <dd className="mono">{repository.main_branch}</dd>
        </div>
        <div>
          <dt>Dernière synchronisation</dt>
          <dd className={repository.index_fresh ? "tone-ok" : "tone-warn"}>
            {repository.synced_at ? ago(repository.synced_at) : "jamais"} · {repository.index_fresh ? "index à jour" : "index à reconstruire"}
          </dd>
        </div>
      </dl>
      {!repository.url && <AttachRemote ws={ws} blocked={blocked} initialNotice={resetNotice} onPending={onPending} onAttached={onAttached} onReset={onReset} />}
      {attached && (
        <span className="tone-ok admin-message" role="status">
          {attached}
        </span>
      )}
      {repository.url && (
        <button type="button" className="btn btn-neutral btn-sm" disabled={busy} onClick={() => void sync()}>
          {busy ? "Synchronisation…" : "Synchroniser"}
        </button>
      )}
      {message && (
        <span className={`tone-${message.tone} admin-message`} role={message.tone === "bad" ? "alert" : "status"}>
          {message.text}
        </span>
      )}
      {codeOwners && (
        <span className="field-hint">
          Sur l'hébergeur, activez la règle de branche « Require review from Code Owners » sur{" "}
          <span className="mono">{repository.main_branch}</span> : une fusion faite hors d'Atlas ne contourne plus les validateurs.
        </span>
      )}
    </>
  );
}
