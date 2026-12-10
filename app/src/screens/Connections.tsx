import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from "react";
import {
  api,
  ApiError,
  UnreachableError,
  type AccessPointDraft,
  type Connection,
  type ConnectionStatus,
  type ConnectionTest,
  type KeyPair,
  type Platform,
  type Workspace,
} from "../api";
import { Banner, RetryAction } from "../components/Banner";
import { Field } from "../components/Field";
import { GitHubConnect } from "../components/GitHubConnect";
import { Icon } from "../components/Icon";
import { Select } from "../components/Select";
import { TableWrap } from "../components/TableWrap";
import { canPickFile, openExternal, pickFile } from "../external";
import { explain, translated, type Explained } from "../messages";
import { href } from "../router";
import { entityLabel } from "../format";

// Mes connexions (guide 10.6, plan 0016) : les points d'accès de l'espace courant et mon
// accès à chacun ; à droite, un nouveau point d'accès, connecté et testé avant d'être
// proposé. Aucun jeton n'arrive jamais ici : le serveur ne rend que des états. Seuls le
// repli Databricks par token personnel, la passphrase Snowflake et le secret OAuth Google
// passent par un champ masqué, vidé après l'envoi. En tête, le dépôt GitHub de l'espace :
// le jeton s'obtient par le device flow, sans aucun champ (plan 0025).

/** Relecture de l'état pendant un flux OAuth, et délai au-delà duquel on abandonne. */
export const OAUTH_POLL_MS = 1000;
export const OAUTH_TIMEOUT_MS = 5 * 60 * 1000;

const PLATFORMS: Record<string, string> = {
  rest: "API REST",
  databricks: "Databricks",
  snowflake: "Snowflake",
  bigquery: "BigQuery",
  fabric: "Microsoft Fabric",
  redshift: "Redshift",
  duckdb: "DuckDB",
};
const AUTHS: Record<string, string> = { apikey: "clé d'API", oauth: "OAuth", pat: "token personnel", sso: "SSO", keypair: "paire de clés" };
const PREFIXES: Record<string, string> = { databricks: "dbx", snowflake: "snow", bigquery: "bq", fabric: "fab", redshift: "rs" };

type Load<T> = { kind: "loading" } | { kind: "ready"; value: T } | { kind: "error"; error: Explained };

function useLoad<T>(load: () => Promise<T>, deps: unknown[], keep = false): Load<T> {
  const [state, setState] = useState<Load<T>>({ kind: "loading" });
  useEffect(() => {
    let alive = true;
    setState((previous) => (keep && previous.kind === "ready" ? previous : { kind: "loading" }));
    load()
      .then((value) => alive && setState({ kind: "ready", value }))
      .catch((reason) => {
        // Serveur injoignable : le bandeau de la coque suffit.
        if (alive && !(reason instanceof UnreachableError)) setState({ kind: "error", error: explain(reason) });
      });
    return () => {
      alive = false;
    };
  }, deps);
  return state;
}

const platformLabel = (id: string) => PLATFORMS[id] ?? id;

/** « Connecté » et son détail (« expire dans 11 j », « session OAuth », « session SSO »),
 * « Token expiré », « Jamais connecté ». */
export function accessLabel(c: Pick<Connection, "my_access" | "auth" | "expires_in_days"> & Partial<Pick<Connection, "platform" | "key_source">>): {
  text: string;
  detail: string | null;
  tone: "ok" | "warn" | "none";
} {
  if (c.my_access === "connected") {
    if (c.auth === "apikey") return { text: "Connecté", detail: c.key_source === "vault" ? "clé au coffre" : c.key_source === "env" ? "clé d'environnement" : "clé d'API", tone: "ok" };
    // Une session SSO se renouvelle tant qu'Atlas s'en sert : pas d'échéance à afficher.
    if (c.auth === "sso") return { text: "Connecté", detail: "session SSO", tone: "ok" };
    if (c.expires_in_days !== null) return { text: "Connecté", detail: `expire dans ${c.expires_in_days} j`, tone: "ok" };
    const detail = c.auth === "oauth" ? "session OAuth" : c.auth === "keypair" ? "paire de clés" : "token personnel";
    return { text: "Connecté", detail, tone: "ok" };
  }
  if (c.my_access === "expired") {
    const text = c.platform === "rest" ? "Clé refusée" : c.auth === "oauth" || c.auth === "sso" ? "Session expirée" : c.auth === "keypair" ? "Clé refusée" : "Token expiré";
    return { text, detail: null, tone: "warn" };
  }
  return { text: "Jamais connecté", detail: null, tone: "none" };
}

// --- flux OAuth -------------------------------------------------------------------------

type Flow =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "connected" }
  | { kind: "failed"; error: Explained; code?: string };

/** Lance le flux natif (l'URL s'ouvre dans le navigateur du système ; pour le SSO
 * Snowflake, c'est Atlas qui l'ouvre et il n'y a pas d'URL), puis relit l'état jusqu'à la
 * connexion, un refus ou le délai de 5 minutes. */
function useOAuth(
  start: (user?: string, secret?: string) => Promise<{ authorize_url: string | null }>,
  read: () => Promise<ConnectionStatus>,
  onConnected: () => void,
  cancel: () => Promise<unknown>,
  explainError: (error: unknown) => Explained = explain,
) {
  const [flow, setFlow] = useState<Flow>({ kind: "idle" });
  // Garde synchrone, posée avant tout rendu, et limitée à la requête qui lance le flux : un
  // second clic dans le même tick ne relance pas l'autorisation. Une fois le flux lancé, rien
  // n'est bloqué ici : abandonner (`reset`) puis relancer remplace l'écoute du premier flux
  // côté serveur, sans `oauth_port_busy`.
  const starting = useRef(false);
  const [isStarting, setIsStarting] = useState(false);
  // Pendant l'annulation, le sondage lirait « Connexion annulée. » : il ne doit pas l'afficher en échec.
  const abandoning = useRef(false);
  const latest = useRef({ read, onConnected });
  latest.current = { read, onConnected };

  useEffect(() => {
    if (flow.kind !== "waiting") return;
    const started = Date.now();
    let alive = true;
    const timer = setInterval(async () => {
      if (Date.now() - started > OAUTH_TIMEOUT_MS) {
        setFlow({ kind: "failed", error: { title: "Délai dépassé", text: "La connexion n'a pas abouti en 5 minutes : réessayer." } });
        return;
      }
      try {
        const state = await latest.current.read();
        if (!alive || abandoning.current) return;
        if (state.flow?.status === "connected") {
          setFlow({ kind: "connected" });
          latest.current.onConnected();
        } else if (state.flow?.status === "failed" || state.flow?.status === "expired") {
          setFlow({ kind: "failed", error: state.flow.error_code?.startsWith("aadsts") ? explain(new ApiError(400, state.flow.error_code, state.flow.error ?? "")) : { title: "Connexion échouée", text: state.flow.error ?? "La plateforme a refusé la connexion." } });
        }
      } catch {
        // la prochaine relecture dira
      }
    }, OAUTH_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [flow.kind]);

  async function connect(user?: string, secret?: string) {
    if (starting.current) return;
    starting.current = true;
    setIsStarting(true);
    try {
      const { authorize_url } = await start(user, secret);
      if (authorize_url) await openExternal(authorize_url);
      setFlow({ kind: "waiting" });
    } catch (reason) {
      setFlow({ kind: "failed", error: explainError(reason), code: reason instanceof ApiError ? reason.code : undefined });
    } finally {
      starting.current = false;
      setIsStarting(false);
    }
  }

  /** Abandonne l'attente : le serveur ferme l'écoute (la page d'autorisation déjà ouverte ne
   * connecte plus rien), puis l'écran relit l'état réel, celui du coffre : le retour du
   * navigateur a pu aboutir pendant l'annulation. Connecté si l'accès y est, repos sinon. Si
   * le serveur ne répond pas, l'écran le dit au lieu de laisser croire que c'est annulé. */
  async function abandon() {
    abandoning.current = true;
    try {
      await cancel();
      if ((await latest.current.read()).my_access === "connected") {
        setFlow({ kind: "connected" });
        latest.current.onConnected();
      } else {
        setFlow({ kind: "idle" });
      }
    } catch (reason) {
      setFlow({ kind: "failed", error: explain(reason) });
    } finally {
      abandoning.current = false;
    }
  }

  return { flow, starting: isStarting, connect, abandon, reset: () => setFlow({ kind: "idle" }) };
}

/** Repli Databricks (décision Q10) : seulement après un échec de l'OAuth, un champ masqué
 * à usage unique, envoyé droit au coffre puis vidé. */
function PersonalToken({ ws, point, onSaved }: { ws: Workspace; point: string; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [failure, setFailure] = useState<Explained | null>(null);
  const id = `pat-${point}`;

  async function save(event: FormEvent) {
    event.preventDefault();
    const token = value;
    setValue(""); // le champ ne garde rien, quoi qu'il arrive
    try {
      await api.personalToken(ws.id, point, token);
      setOpen(false);
      onSaved();
    } catch (reason) {
      setFailure(explain(reason));
    }
  }

  if (!open) {
    return (
      <button type="button" className="link-button" onClick={() => setOpen(true)}>
        Utiliser un token personnel
      </button>
    );
  }
  return (
    <form className="pat-form" onSubmit={(event) => void save(event)}>
      <label htmlFor={id}>Token personnel Databricks</label>
      <input
        id={id}
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        aria-describedby={`${id}-hint`}
      />
      <span id={`${id}-hint`} className="field-hint">
        Envoyé une seule fois au coffre de ce poste, jamais affiché ni enregistré ailleurs.
      </span>
      <div className="pat-actions">
        <button type="submit" className="btn btn-secondary btn-sm" disabled={!value.trim()}>
          Ranger dans le coffre
        </button>
        <button type="button" className="btn btn-neutral btn-sm" onClick={() => setOpen(false)}>
          Annuler
        </button>
      </div>
      {failure && <span className="field-error">{failure.text}</span>}
    </form>
  );
}

/** Secret Google à usage unique, vidé dès le lancement. */
export function GoogleSecret({ id, onSubmit, disabled, error }: { id: string; onSubmit: (secret: string) => void; disabled?: boolean; error?: string }) {
  const [secret, setSecret] = useState("");
  const submit = () => { if (disabled || !secret.trim()) return; const value = secret; setSecret(""); onSubmit(value); };
  return <div className="pat-form">
    <label htmlFor={id}>Secret du client OAuth</label>
    <input id={id} type="password" autoComplete="off" value={secret} onChange={(event) => setSecret(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); submit(); } }} aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`} />
    <span id={`${id}-hint`} className="field-hint">Identifiants du client « application de bureau » dans la console Google Cloud ; le secret reste dans le coffre de ce poste.</span>
    {error && <span id={`${id}-error`} className="field-error" role="alert">{error}</span>}
    <button type="button" className="btn btn-secondary btn-sm" disabled={disabled || !secret.trim()} onClick={submit}>Se connecter</button>
  </div>;
}

/** Connexion Snowflake (plan 0018) : l'identifiant, puis le SSO (le navigateur s'ouvre)
 * ou la paire de clés (chemin du fichier, passphrase masquée envoyée au coffre puis
 * vidée). Dans le panneau, ce n'est pas un formulaire : il est déjà dans celui de la
 * déclaration. */
function SnowflakeLogin({
  id,
  mode,
  login,
  keyFile,
  asForm,
  disabled,
  onSso,
  onKeyPair,
  onCancel,
}: {
  id: string;
  mode: "sso" | "keypair";
  login: string | null;
  keyFile: string | null;
  asForm: boolean;
  disabled?: boolean;
  onSso: (user: string) => void;
  onKeyPair: (keyPair: KeyPair) => Promise<void>;
  onCancel?: () => void;
}) {
  const [user, setUser] = useState(login ?? "");
  const [path, setPath] = useState(keyFile ?? "");
  const [passphrase, setPassphrase] = useState("");
  const [failure, setFailure] = useState<Explained | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = user.trim() !== "" && (mode === "sso" || path.trim() !== "");

  async function submit() {
    setFailure(null);
    if (mode === "sso") {
      onSso(user.trim());
      return;
    }
    const secret = passphrase;
    setPassphrase(""); // le champ ne garde rien, quoi qu'il arrive
    setBusy(true);
    try {
      await onKeyPair({ user: user.trim(), private_key_file: path.trim(), ...(secret ? { passphrase: secret } : {}) });
    } catch (reason) {
      setFailure(explain(reason));
    } finally {
      setBusy(false);
    }
  }

  async function choose() {
    try {
      const chosen = await pickFile("Fichier de clé privée Snowflake");
      if (chosen) setPath(chosen);
    } catch (reason) {
      setFailure(explain(reason));
    }
  }

  const fields = (
    <>
      <label htmlFor={`${id}-user`}>Identifiant Snowflake</label>
      <input id={`${id}-user`} autoComplete="username" spellCheck={false} value={user} onChange={(event) => setUser(event.target.value)} />
      {mode === "keypair" && (
        <>
          <label htmlFor={`${id}-key`}>Fichier de clé privée</label>
          <div className="key-file">
            <input
              id={`${id}-key`}
              className="mono"
              spellCheck={false}
              placeholder="/Users/…/rsa_key.p8"
              value={path}
              onChange={(event) => setPath(event.target.value)}
              aria-describedby={`${id}-key-hint`}
            />
            {canPickFile() && (
              <button type="button" className="btn btn-neutral btn-sm" onClick={() => void choose()}>
                Choisir…
              </button>
            )}
          </div>
          <span id={`${id}-key-hint`} className="field-hint">
            Chemin absolu. La clé reste où elle est : Atlas la relit à chaque connexion, sans la copier.
          </span>
          <label htmlFor={`${id}-passphrase`}>Passphrase (si la clé est chiffrée)</label>
          <input
            id={`${id}-passphrase`}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            aria-describedby={`${id}-passphrase-hint`}
          />
          <span id={`${id}-passphrase-hint`} className="field-hint">
            Envoyée une seule fois au coffre de ce poste, jamais affichée ni enregistrée ailleurs.
          </span>
        </>
      )}
      <div className="pat-actions">
        <button
          type={asForm ? "submit" : "button"}
          className={`btn btn-sm ${asForm ? "btn-secondary" : "btn-primary"}`}
          disabled={!ready || busy || disabled}
          onClick={asForm ? undefined : () => void submit()}
        >
          {mode === "sso" ? "Ouvrir le SSO" : "Ranger dans le coffre"}
        </button>
        {onCancel && (
          <button type="button" className="btn btn-neutral btn-sm" onClick={onCancel}>
            Annuler
          </button>
        )}
      </div>
      {failure && (
        <span className="field-error" role="alert">
          {failure.text}
        </span>
      )}
    </>
  );
  if (!asForm) return <div className="pat-form snowflake-login">{fields}</div>;
  return (
    <form
      className="pat-form snowflake-login"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {fields}
    </form>
  );
}

/** Le résultat d'un test. Un code traduit dit quoi faire ; sinon, le message du serveur.
 * `reconnect` : l'accès est à refaire, la ligne doit proposer « Reconnecter ». */
function testMessage(result: ConnectionTest): { text: string; tone: "ok" | "bad"; reconnect?: boolean } {
  if (result.ok) return { text: `Connexion OK · ${result.latency_ms} ms`, tone: "ok" };
  const known = result.error ? translated(result.error.code) : undefined;
  if (known) return { text: `${known.title}. ${known.text}`, tone: "bad", reconnect: known.action === "reconnect" };
  return { text: result.error?.message ?? "La connexion a échoué.", tone: "bad" };
}

// --- écran ------------------------------------------------------------------------------

export function Connections({ ws, heading }: { ws: Workspace; heading: RefObject<HTMLHeadingElement> }) {
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<{ mode: "edit" | "remove"; connection: Connection } | null>(null);
  const list = useLoad(() => api.connections(ws.id), [ws.id, revision], true);
  const listAnswered = useRef(false);
  if (list.kind !== "loading") listAnswered.current = true;
  const platforms = useLoad(() => api.platforms(ws.id), [ws.id]);
  const catalog = useLoad(() => api.platformCatalog(ws.id), [ws.id]);
  const panel = useRef<HTMLElement>(null);
  const canDeclare = ws.role !== "lecteur";
  const canChoosePlatform = platforms.kind === "ready" && platforms.value.some((p) => p.supported);
  const reload = () => setRevision((n) => n + 1);

  const openPanel = () => {
    setSelected(null);
    panel.current?.scrollIntoView?.({ block: "nearest" });
    panel.current?.querySelector<HTMLElement>("select, input")?.focus();
  };

  return (
    <>
      <div className="main-head connections-head">
        <div className="main-title">
          <h1 ref={heading} tabIndex={-1}>
            Mes connexions
          </h1>
          <span className="muted">Espace {ws.name} · vos tokens sont chiffrés sur cette machine, jamais sur un serveur ni dans Git.</span>
        </div>
        {canDeclare && canChoosePlatform && (
          <button type="button" className="btn btn-primary" onClick={openPanel} disabled={!listAnswered.current}>
            <Icon name="plus" className="icon-sm" />
            Ajouter un point d'accès
          </button>
        )}
      </div>
      <div className="connections">
        <div className="connections-list">
          <GitHubAccess ws={ws} />
          {list.kind === "loading" && (
            <p className="muted" role="status">
              Chargement des points d'accès…
            </p>
          )}
          {list.kind === "error" && (
            <Banner tone="bad" title={list.error.title} action={<RetryAction onRetry={reload} />}>
              {list.error.text}
            </Banner>
          )}
          {list.kind === "ready" && list.value.length === 0 && (
            <div className="placeholder">
              L'espace <strong>{ws.name}</strong> ne déclare encore aucun point d'accès.
              {canDeclare && " Ajoutez celui de votre entité : il sera proposé au référent de l'espace."}
            </div>
          )}
          {list.kind === "ready" && list.value.length > 0 && (
            <TableWrap label="Tableau : Points d'accès de l'espace">
              <table className="table connections-table" aria-label="Points d'accès de l'espace">
                <thead>
                  <tr>
                    <th scope="col">Plateforme</th>
                    <th scope="col">Schéma</th>
                    <th scope="col">Propriétaire</th>
                    <th scope="col">Fraîcheur</th>
                    <th scope="col">Mon accès</th>
                    <th scope="col">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {list.value.map((c) => (
                    <Row key={`${ws.id}/${c.access_point}`} ws={ws} connection={c} onChanged={reload} onSelect={(mode) => setSelected({ mode, connection: c })} />
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </div>
        {canDeclare && platforms.kind === "loading" && <p role="status">Chargement des plateformes…</p>}
        {canDeclare && platforms.kind === "error" && <Banner tone="bad" title={platforms.error.title}>{platforms.error.text}</Banner>}
        {canDeclare && platforms.kind === "ready" && !canChoosePlatform && (
          <aside className="card connections-panel" aria-label="Configurer les plateformes">
            <h2 className="section-label">Aucune plateforme connectable autorisée</h2>
            <p>Un référent de l'espace doit autoriser une plateforme prise en charge dans l'administration avant d'ajouter un point d'accès.</p>
            {!ws.git_remote && <p>Cet espace n'a pas encore de dépôt distant : rattachez-en un dans l'administration avant d'autoriser une plateforme.</p>}
            {ws.space_referent && <a className="btn btn-primary" href={href.view(ws.id, "administration")}>Configurer les plateformes</a>}
          </aside>
        )}
        {canDeclare && canChoosePlatform && !listAnswered.current && <p role="status">Chargement du formulaire…</p>}
        {canDeclare && selected?.mode === "remove" && <RemovalPanel ws={ws} connection={selected.connection} onCancel={() => setSelected(null)} />}
        {canDeclare && (canChoosePlatform || selected?.mode === "edit") && listAnswered.current && selected?.mode !== "remove" && (
          <NewAccessPoint
            key={selected?.connection.access_point ?? "new"}
            editing={selected?.connection ?? null}
            onCancel={() => setSelected(null)}
            panelRef={panel}
            ws={ws}
            platforms={platforms.kind === "ready" ? platforms.value : []}
            hasOtherPlatform={catalog.kind === "ready" && catalog.value.some((p) => p.supported && !p.allowed)}
            taken={list.kind === "ready" ? list.value.map((c) => c.access_point) : []}
            onDeclared={reload}
          />
        )}
      </div>
    </>
  );
}

/** Le dépôt GitHub de l'espace : propositions, revues, fusions et dépôts privés. */
function GitHubAccess({ ws }: { ws: Workspace }) {
  const [revision, setRevision] = useState(0);
  const status = useLoad(() => api.github(ws.id), [ws.id, revision], true);
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [busy, setBusy] = useState(false);
  if (status.kind !== "ready" || !status.value.applies) return null;
  const s = status.value;
  const reload = () => setRevision((n) => n + 1);

  async function disconnect() {
    setBusy(true);
    setMessage(null);
    try {
      await api.disconnectGitHub(ws.id);
      setMessage({ text: "Jeton retiré du coffre. Pour le révoquer chez GitHub : Settings › Applications.", tone: "ok" });
      reload();
    } catch (reason) {
      setMessage({ text: explain(reason).text, tone: "bad" });
    } finally {
      setBusy(false);
    }
  }

  const connected = s.state === "connected";
  const access = connected
    ? { text: "Connecté", detail: s.source === "environment" ? "jeton de l'environnement" : s.account ? `@${s.account}` : null, tone: "ok" }
    : s.state === "expired"
      ? { text: "Jeton refusé", detail: null, tone: "warn" }
      : { text: "Jamais connecté", detail: null, tone: "none" };
  let actions;
  if (!s.configured && !connected) {
    actions = <span className="muted">Connexion GitHub non configurée pour cette installation</span>;
  } else if (connected && s.source === "vault") {
    actions = (
      <button type="button" className="btn btn-danger btn-sm" aria-label="Déconnecter GitHub" disabled={busy} onClick={() => void disconnect()}>
        Déconnecter
      </button>
    );
  } else if (!connected) {
    actions = (
      <GitHubConnect
        workspace={ws.id}
        primary={s.state === "expired"}
        label={s.state === "expired" ? "Reconnecter GitHub" : "Se connecter à GitHub"}
        onConnected={(_, account) => {
          setMessage({ text: account ? `Connecté à GitHub en tant que @${account}.` : "Connecté à GitHub.", tone: "ok" });
          reload();
        }}
      />
    );
  }

  return (
    <section className="connections-github" aria-labelledby="github-access">
      <h2 id="github-access" className="section-label">
        Dépôt de l'espace
      </h2>
      <div className="connections-github-row">
        <div className="connections-github-repo">
          <strong>GitHub</strong>
          <span className="connections-sub mono">{ws.git_remote}</span>
        </div>
        <div>
          <span className={`convergence tone-${access.tone}`}>
            <span className="dot" aria-hidden="true" />
            {access.text}
          </span>
          {access.detail && (
            <span className="connections-sub connections-detail">
              <span className="sr-only"> · </span>
              {access.detail}
            </span>
          )}
        </div>
        <div className="connections-actions">{actions}</div>
      </div>
      {message && (
        <span className={`connections-message tone-${message.tone}`} role="status">
          {message.text}
        </span>
      )}
    </section>
  );
}

function Row({ ws, connection: c, onChanged, onSelect }: { ws: Workspace; connection: Connection; onChanged: () => void; onSelect: (mode: "edit" | "remove") => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [secretSubmitted, setSecretSubmitted] = useState(false);
  const oauth = useOAuth(
    (user, secret) => api.authorize(ws.id, c.access_point, user, secret),
    () => api.connectionStatus(ws.id, c.access_point),
    () => {
      setMessage(null);
      onChanged();
    },
    () => api.cancelAuthorization(ws.id, c.access_point),
    (reason) => reason instanceof ApiError && reason.code === "oauth_client_required"
      ? { ...explain(reason), text: reason.message }
      : explain(reason),
  );
  const snowflake = c.platform === "snowflake";
  const google = c.platform === "bigquery";
  const fabric = c.platform === "fabric";
  const declarationError = oauth.flow.kind === "failed" && (oauth.flow.code === "oauth_client_required" || oauth.flow.code === "invalid_access_point");
  const secretRequired = oauth.flow.kind === "failed" && oauth.flow.code === "client_secret_required";
  const mode = c.auth_mode === "keypair" ? "keypair" : "sso";
  const access = accessLabel(c);
  const name = platformLabel(c.platform);
  const label = `${name} · ${c.access_point}`;

  async function test() {
    setBusy(true);
    setMessage(null);
    try {
      const result = testMessage(await api.testConnection(ws.id, c.access_point));
      setMessage(result);
      // Le test a pu constater l'accès perdu : la liste se relit, la ligne propose « Reconnecter ».
      if (result.reconnect) onChanged();
    } catch (reason) {
      setMessage({ text: explain(reason).text, tone: "bad" });
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    setBusy(true);
    setMessage(null);
    try {
      const done = await api.revokeConnection(ws.id, c.access_point);
      oauth.reset();
      setMessage({ text: c.platform === "rest" ? "Clé retirée du coffre." : done.remote_revoked ? `Accès révoqué, ici et chez ${name}.` : fabric ? "Accès retiré du coffre local ; le jeton Microsoft ne peut pas être révoqué ici." : "Accès retiré du coffre.", tone: "ok" });
      onChanged();
    } catch (reason) {
      setMessage({ text: explain(reason).text, tone: "bad" });
    } finally {
      setBusy(false);
    }
  }

  let actions;
  if (!c.allowed) {
    actions = <span className="muted">Plateforme retirée par le référent</span>;
  } else if (c.platform === "rest") {
    const command = `atlas rest-key ${ws.id} ${c.access_point}`;
    if (c.my_access === "never" || c.my_access === "expired") {
      actions = <span className="muted">{c.my_access === "never" ? "Clé à enregistrer avec :" : "Clé refusée : la réenregistrer avec :"}<code className="mono connections-command">{command}</code></span>;
    } else if (c.key_source === "vault") {
      actions = <button type="button" className="btn btn-danger btn-sm" aria-label={`Retirer la clé ${label}`} disabled={busy} onClick={() => void revoke()}>Retirer la clé</button>;
    } else if (c.key_source === "env") {
      actions = <span className="muted">Clé lue dans :<code className="mono connections-command">{`ATLAS_REST_KEY_${c.access_point.toUpperCase().replaceAll("-", "_")}`}</code></span>;
    }
  } else if (!c.supported) {
    actions = <span className="muted">Bientôt dans Atlas</span>;
  } else if (oauth.flow.kind === "waiting") {
    actions = (
      <>
        <span className="muted" role="status">
          Terminez la connexion dans le navigateur…
        </span>
        <button type="button" className="btn btn-neutral btn-sm" aria-label={`Annuler la connexion ${label}`} onClick={() => void oauth.abandon()}>
          Annuler
        </button>
      </>
    );
  } else if (declarationError) {
    actions = <span className="muted">Ce point d’accès doit être complété par une proposition.</span>;
  } else if (google && secretRequired && !oauth.starting) {
    actions = <GoogleSecret id={`google-${c.access_point}`} disabled={oauth.starting} error={secretRequired && oauth.flow.kind === "failed" && (c.client_secret_known || secretSubmitted) ? oauth.flow.error.text : undefined} onSubmit={(secret) => { setSecretSubmitted(true); setLoginOpen(false); void oauth.connect(undefined, secret); }} />;
  } else if (loginOpen) {
    actions = (
      <SnowflakeLogin
        id={`sf-${c.access_point}`}
        mode={mode}
        login={c.login}
        keyFile={c.private_key_file}
        asForm
        disabled={oauth.starting}
        onSso={(user) => {
          setLoginOpen(false);
          void oauth.connect(user);
        }}
        onKeyPair={async (keyPair) => {
          await api.keyPair(ws.id, c.access_point, keyPair);
          setLoginOpen(false);
          setMessage({ text: "Clé enregistrée : la passphrase est dans le coffre de ce poste.", tone: "ok" });
          onChanged();
        }}
        onCancel={() => setLoginOpen(false)}
      />
    );
  } else if (c.my_access === "connected") {
    actions = (
      <>
        <button type="button" className="btn btn-neutral btn-sm" aria-label={`Tester ${label}`} disabled={busy} onClick={() => void test()}>
          Tester
        </button>
        <button type="button" className="btn btn-danger btn-sm" aria-label={`Révoquer ${label}`} disabled={busy} onClick={() => void revoke()}>
          Révoquer
        </button>
      </>
    );
  } else {
    const again = c.my_access === "expired";
    actions = (
      <button
        type="button"
        className={`btn btn-sm ${again ? "btn-primary" : "btn-secondary"}`}
        aria-label={fabric && !again ? `Se connecter avec Microsoft · ${c.access_point}` : `${again ? "Reconnecter" : "Se connecter à"} ${label}`}
        disabled={oauth.starting}
        onClick={() => {
          setMessage(null);
          if (snowflake) setLoginOpen(true);
          else void oauth.connect();
        }}
      >
        {again ? "Reconnecter" : fabric ? "Se connecter avec Microsoft" : "Se connecter"}
      </button>
    );
  }

  return (
    <tr>
      <td>
        <strong>{name}</strong>
        <span className="connections-sub">
          {entityLabel(ws, c.entity)} · {c.platform === "rest" ? AUTHS.apikey : google ? "OAuth Google" : fabric ? "OAuth Entra" : c.auth ? AUTHS[c.auth] : c.supported ? AUTHS[c.auth_mode ?? "oauth"] : "bientôt"}
        </span>
      </td>
      <td className="mono">{c.schema ?? "—"}</td>
      <td>{c.owner_name ?? c.owner}</td>
      <td>{c.freshness ?? "—"}</td>
      <td>
        <span className={`convergence tone-${access.tone}`}>
          <span className="dot" aria-hidden="true" />
          {access.text}
        </span>
        {access.detail && (
          <span className="connections-sub connections-detail">
            <span className="sr-only"> · </span>
            {access.detail}
          </span>
        )}
      </td>
      <td>
        <div className="connections-actions">{actions}{ws.role !== "lecteur" && c.platform !== "rest" && <>
          <button type="button" className="btn btn-neutral btn-sm" aria-label={`Modifier le point d'accès ${c.access_point}`} onClick={() => onSelect("edit")}>Modifier</button>
          <button type="button" className="btn btn-danger btn-sm" aria-label={`Retirer le point d'accès ${c.access_point}`} onClick={() => onSelect("remove")}>Retirer</button>
        </>}</div>
        {message && (
          <span className={`connections-message tone-${message.tone}`} role="status">
            {message.text}
          </span>
        )}
        {oauth.flow.kind === "failed" && !secretRequired && (
          <div className="connections-failure">
            <span className="field-error" role="alert">
              {oauth.flow.error.title} : {oauth.flow.error.text}
            </span>
            {c.platform === "databricks" && <PersonalToken ws={ws} point={c.access_point} onSaved={onChanged} />}
          </div>
        )}
      </td>
    </tr>
  );
}

// --- nouveau point d'accès ----------------------------------------------------------------

type Draft = {
  platform: string;
  id: string;
  host: string;
  warehouse: string;
  schema: string;
  entity: string;
  freshness: string;
  /** Snowflake (plan 0018) : rôle, mode d'authentification, compte si l'hôte ne le dit pas. */
  role: string;
  auth: "sso" | "keypair";
  account: string;
  project?: string;
  location?: string;
  database?: string;
  tenant_id?: string;
  oauth_client_id?: string;
};

const EMPTY_DRAFT: Draft = { platform: "", id: "", host: "", warehouse: "", schema: "", entity: "", freshness: "", role: "", auth: "sso", account: "" };

/** Identifiant proposé : préfixe de la plateforme et suffixe de l'entité (dbx-fr). */
export function suggestedId(platform: string, entity: string): string {
  const prefix = PREFIXES[platform] ?? platform.slice(0, 4);
  const suffix = entity ? (entity.split("-").at(-1) ?? entity) : "groupe";
  return `${prefix}-${suffix}`;
}

/** Le brouillon tel que le serveur l'attend : https par défaut, champs vides omis. */
export function toAccessPoint(draft: Draft, owner: string): AccessPointDraft {
  const host = draft.platform === "bigquery" ? "https://bigquery.googleapis.com" : draft.host.trim();
  const point: AccessPointDraft = {
    id: draft.id.trim(),
    platform: draft.platform,
    host: host && !/^https?:\/\//.test(host) ? `https://${host}` : host,
    owner,
  };
  const warehouse = draft.warehouse.trim();
  if (draft.platform === "databricks" && warehouse) {
    if (warehouse.startsWith("/")) point.http_path = warehouse;
    else point.warehouse_id = warehouse;
  }
  if (draft.platform === "snowflake") {
    if (warehouse) point.warehouse = warehouse;
    if (draft.role.trim()) point.role = draft.role.trim();
    point.auth = draft.auth;
    if (draft.account.trim()) point.account = draft.account.trim();
  }
  if (draft.platform === "bigquery") {
    if (draft.project?.trim()) point.project = draft.project.trim();
    if (draft.location?.trim()) point.location = draft.location.trim();
    if (draft.oauth_client_id?.trim()) point.oauth_client_id = draft.oauth_client_id.trim();
  }
  if (draft.platform === "fabric") {
    if (draft.database?.trim()) point.database = draft.database.trim();
    if (draft.tenant_id?.trim()) point.tenant_id = draft.tenant_id.trim();
    if (draft.oauth_client_id?.trim()) point.oauth_client_id = draft.oauth_client_id.trim();
  }
  if (draft.schema.trim()) point.schema = draft.schema.trim();
  if (draft.entity) point.entity = draft.entity;
  if (draft.freshness.trim()) point.freshness = draft.freshness.trim();
  return point;
}

/** Même périmètre que la validation du serveur : SQL Fabric ou boucle locale. */
function validFabricHost(value: string): boolean {
  const host = value.trim();
  if (!host) return false;
  try {
    const fullHost = host.includes("://") ? host : `https://${host}`;
    if (!/^https?:\/\/[^/?#]+\/?$/i.test(fullHost)) return false;
    const url = new URL(fullHost);
    if (url.username || url.password) return false;
    const local = url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
    if (local) return true;
    const authority = host.replace(/^[a-z]+:\/\//i, "").split(/[/?#]/)[0];
    return url.protocol === "https:" && !authority.includes(":") && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.datawarehouse\.fabric\.microsoft\.com$/.test(url.hostname);
  } catch {
    return false;
  }
}

function NewAccessPoint({
  panelRef,
  editing,
  onCancel,
  ws,
  platforms,
  hasOtherPlatform,
  taken,
  onDeclared,
}: {
  panelRef: RefObject<HTMLElement>;
  editing: Connection | null;
  onCancel: () => void;
  ws: Workspace;
  platforms: Platform[];
  hasOtherPlatform: boolean;
  taken: string[];
  onDeclared: () => void;
}) {
  const first = platforms.find((p) => p.supported)?.id ?? platforms[0]?.id ?? "";
  // Par défaut, la première entité dont le point d'accès n'est pas encore déclaré.
  const [free] = useState(() => ws.entities.find((e) => !taken.includes(suggestedId(first, e))));
  const original = editing?.declaration;
  const [draft, setDraft] = useState<Draft>(() => original ? {
    ...EMPTY_DRAFT, platform: original.platform, id: original.id, host: original.host,
    warehouse: original.warehouse_id ?? original.http_path ?? original.warehouse ?? "",
    schema: original.schema ?? "", entity: original.entity ?? "", freshness: original.freshness ?? "",
    role: original.role ?? "", auth: original.auth ?? "sso", account: original.account ?? "",
    project: original.project ?? "", location: original.location ?? "", database: original.database ?? "", tenant_id: original.tenant_id ?? "", oauth_client_id: original.oauth_client_id ?? "",
  } : EMPTY_DRAFT);
  const [keyStored, setKeyStored] = useState(false);
  const [entityTouched, setEntityTouched] = useState(!!editing);
  const [idTouched, setIdTouched] = useState(!!editing);
  const [test, setTest] = useState<{ text: string; tone: "ok" | "bad" } | null>(null);
  const [failure, setFailure] = useState<Explained | null>(null);
  const [justification, setJustification] = useState("");
  const [declared, setDeclared] = useState<{ id: number; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [draftRevision, setDraftRevision] = useState(0);
  const platform = draft.platform || first;
  const entity = entityTouched ? draft.entity : (free ?? ws.entities[0] ?? "");
  const id = idTouched ? draft.id : suggestedId(platform, entity);
  const editable = toAccessPoint({ ...draft, platform, entity, id }, original?.owner ?? ws.account);
  const preserved = { ...original };
  for (const key of ["entity", "schema", "freshness", "warehouse_id", "http_path", "warehouse", "role", "auth", "account", "project", "location", "database", "tenant_id", "oauth_client_id"] as const) delete preserved[key];
  const point = { ...preserved, ...editable, ...(original?.platform === "bigquery" ? { host: original.host } : {}) };
  const initialPoint = useRef(JSON.stringify(point, Object.keys(point).sort()));
  const unchanged = !!original && JSON.stringify(point, Object.keys(point).sort()) === initialPoint.current;
  const supported = platforms.find((p) => p.id === platform)?.supported ?? false;
  const explainDraft = (reason: unknown): Explained => {
    if (!(reason instanceof ApiError) || reason.code !== "invalid_access_point") return explain(reason);
    const diagnostics = reason.issues.flatMap((issue) =>
      typeof issue === "object" && issue !== null && "message" in issue && typeof issue.message === "string" && issue.message.trim()
        ? [issue.message.trim()] : []);
    return {
      title: platform === "bigquery" ? "Point d'accès invalide" : "L'opération a échoué",
      text: `${diagnostics.length ? diagnostics.join(" ") : reason.message} Corrigez les champs indiqués, puis réessayez.`,
    };
  };
  // Le point tel qu'il était au lancement : l'identifiant a pu être modifié depuis.
  const launched = useRef(point);
  const oauth = useOAuth(
    (user, secret) => {
      launched.current = point;
      return api.authorizeDraft(ws.id, point, user, secret);
    },
    () => api.draftStatus(ws.id, point),
    () => setTest(null),
    () => api.cancelDraftAuthorization(ws.id, launched.current),
    explainDraft,
  );
  const storedDrafts = useLoad(() => api.draftCredentials(ws.id),
    [ws.id, draftRevision, keyStored, declared?.id, oauth.flow.kind]);
  const snowflake = platform === "snowflake";
  const google = platform === "bigquery";
  const fabric = platform === "fabric";
  const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const fabricHostValid = validFabricHost(draft.host);
  const fabricReady = fabricHostValid && !!draft.database?.trim() && !!draft.schema.trim() && guid.test(draft.tenant_id?.trim() ?? "") && guid.test(draft.oauth_client_id?.trim() ?? "");
  const projectValid = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(draft.project?.trim() ?? "");
  const googleReady = projectValid && !!draft.oauth_client_id?.trim();

  const set = (key: keyof Draft) => (event: { target: { value: string } }) => {
    if (key === "entity") setEntityTouched(true);
    setDraft({ ...draft, platform, entity, [key]: event.target.value });
    setTest(null);
    setFailure(null);
    setDeclared(null);
    setKeyStored(false);
    if (oauth.flow.kind !== "waiting") oauth.reset();
  };

  async function runTest() {
    setBusy(true);
    setTest(null);
    setFailure(null);
    try {
      setTest(testMessage(await api.testDraft(ws.id, point)));
    } catch (reason) {
      setFailure(explainDraft(reason));
    } finally {
      setBusy(false);
    }
  }

  async function declare(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setFailure(null);
    try {
      setDeclared(await api.declareAccessPoint(ws.id, point, justification.trim()));
      setJustification("");
      onDeclared();
    } catch (reason) {
      setFailure(explainDraft(reason));
    } finally {
      setBusy(false);
    }
  }

  async function forgetDraft(accessPoint: string) {
    setBusy(true);
    setFailure(null);
    try {
      await api.forgetDraftCredential(ws.id, accessPoint);
      setDraftRevision((previous) => previous + 1);
      if (accessPoint === id) {
        setKeyStored(false);
        oauth.reset();
      }
    } catch (reason) {
      setFailure(explain(reason));
    } finally {
      setBusy(false);
    }
  }

  const connected = oauth.flow.kind === "connected" || keyStored;
  return (
    <aside ref={panelRef} className="card connections-panel" aria-labelledby="new-access-point">
      <h2 id="new-access-point" className="section-label">
        {editing ? `Modifier le point d'accès ${editing.access_point}` : "Nouveau point d'accès"}
      </h2>
      {editing && <button type="button" className="btn btn-neutral" onClick={onCancel}>Annuler</button>}
      <form className="form connections-form" onSubmit={(event) => void declare(event)}>
        {/* Verrouillés dès le lancement et le temps de la connexion : le serveur autorise le point tel qu'il était au
            lancement, un champ modifié ferait suivre une autre connexion que celle en cours. */}
        <fieldset className="connections-fields" disabled={oauth.starting || oauth.flow.kind === "waiting"}>
          <Field label="Plateforme (autorisées par le référent)" id="ap-platform">
            <Select value={platform} onChange={set("platform")} disabled={!!editing}>
              {editing && !platforms.some((p) => p.id === platform) && <option value={platform}>{platformLabel(platform)}</option>}
              {platforms.map((p) => (
                <option key={p.id} value={p.id} disabled={!p.supported}>
                  {p.label}
                  {p.supported ? "" : " (bientôt)"}
                </option>
              ))}
            </Select>
          </Field>
          {!editing && hasOtherPlatform && (
            <span className="field-hint">
              {ws.space_referent
                ? <a href={href.view(ws.id, "administration")}>Autoriser une autre plateforme dans l'Administration</a>
                : "Une autre plateforme ? Un référent de l'espace l'autorise dans l'Administration."}
            </span>
          )}
          <Field label="Entité" id="ap-entity">
            <Select value={entity} onChange={set("entity")}>
              {ws.entities.map((e) => (
                <option key={e} value={e}>
                  {entityLabel(ws, e)}
                </option>
              ))}
              <option value="">Groupe</option>
            </Select>
          </Field>
          <Field label="Identifiant" id="ap-id" hint="Nom du point d'accès dans access_points.yaml.">
            <input
              className="mono"
              readOnly={!!editing}
              value={id}
              onChange={(event) => {
                setIdTouched(true);
                set("id")(event);
              }}
            />
          </Field>
          {!google && <Field label={fabric ? "Serveur SQL" : "Hôte"} id="ap-host" error={fabric && draft.host.trim() && !fabricHostValid ? "Indiquez un serveur SQL Fabric ou une boucle locale valide." : undefined} hint={fabric ? "Point de terminaison SQL du Warehouse ou du Lakehouse (étape 4 du mode opératoire)." : undefined}>
            <input
              placeholder={fabric ? "…datawarehouse.fabric.microsoft.com" : snowflake ? "xy12345.eu-west-1.snowflakecomputing.com" : "adb-xxxx.azuredatabricks.net"}
              value={draft.host}
              onChange={set("host")}
            />
          </Field>}
          {fabric && <>
            <Field label="Base" id="ap-database" required hint="Nom du Warehouse ou du Lakehouse (étape 4 du mode opératoire)."><input aria-required="true" className="mono" placeholder="Warehouse ou Lakehouse" value={draft.database ?? ""} onChange={set("database")} /></Field>
            <Field label="ID de l'annuaire (locataire)" id="ap-tenant" required hint="GUID de l'annuaire, dans la vue d'ensemble Entra (étape 2.6)." error={draft.tenant_id && !guid.test(draft.tenant_id.trim()) ? "Format GUID attendu." : undefined}><input aria-required="true" className="mono" placeholder="GUID" value={draft.tenant_id ?? ""} onChange={set("tenant_id")} /></Field>
            <Field label="ID d'application (client)" id="ap-client" required hint="GUID de l'application Entra (étape 2.6 du mode opératoire)." error={draft.oauth_client_id && !guid.test(draft.oauth_client_id.trim()) ? "Format GUID attendu." : undefined}><input aria-required="true" className="mono" placeholder="GUID" value={draft.oauth_client_id ?? ""} onChange={set("oauth_client_id")} /></Field>
          </>}
          {google && <>
            <Field label="Projet" id="ap-project" required error={draft.project && !projectValid ? "De 6 à 30 caractères : minuscules, chiffres et tirets ; commence par une lettre et finit par une lettre ou un chiffre." : undefined}><input aria-required="true" className="mono" value={draft.project ?? ""} onChange={set("project")} /></Field>
            <Field label="Emplacement" id="ap-location"><input className="mono" value={draft.location ?? ""} onChange={set("location")} /></Field>
            <Field label="Client OAuth" id="ap-oauth-client" required><input aria-required="true" className="mono" value={draft.oauth_client_id ?? ""} onChange={set("oauth_client_id")} /></Field>
          </>}
          {platform === "databricks" && (
            <Field label="SQL warehouse" id="ap-warehouse" hint="Identifiant, ou chemin HTTP /sql/1.0/warehouses/…">
              <input className="mono" value={draft.warehouse} onChange={set("warehouse")} />
            </Field>
          )}
          {snowflake && (
            <>
              <Field label="Compte" id="ap-account" hint="Seulement si l'hôte n'est pas en …snowflakecomputing.com.">
                <input className="mono" value={draft.account} onChange={set("account")} />
              </Field>
              <Field label="Entrepôt" id="ap-warehouse" hint="Sinon, l'entrepôt par défaut de votre utilisateur.">
                <input className="mono" placeholder="WH_FINANCE" value={draft.warehouse} onChange={set("warehouse")} />
              </Field>
              <Field label="Rôle" id="ap-role">
                <input className="mono" value={draft.role} onChange={set("role")} />
              </Field>
              <Field label="Authentification" id="ap-auth">
                <Select value={draft.auth} onChange={set("auth")}>
                  <option value="sso">SSO de l'entreprise</option>
                  <option value="keypair">Paire de clés</option>
                </Select>
              </Field>
            </>
          )}
          <Field label={google ? "Jeu de données" : "Schéma"} id="ap-schema">
            <input className="mono" placeholder={fabric ? "finance" : snowflake ? "BASE.SCHEMA" : "catalogue.schema"} value={draft.schema} onChange={set("schema")} />
          </Field>
          <Field label="Fraîcheur" id="ap-freshness">
            <input placeholder="Quotidienne · 06:10" value={draft.freshness} onChange={set("freshness")} />
          </Field>
        </fieldset>

        {!editing && <>{google ? (
          <GoogleSecret id="ap-google-secret" disabled={!supported || !googleReady || oauth.flow.kind === "waiting" || oauth.starting} onSubmit={(secret) => void oauth.connect(undefined, secret)} />
        ) : snowflake ? (
          <SnowflakeLogin
            key={`${id}/${draft.auth}`}
            id="ap-snowflake"
            mode={draft.auth}
            login={null}
            keyFile={null}
            asForm={false}
            disabled={!supported || oauth.flow.kind === "waiting" || oauth.starting}
            onSso={(user) => void oauth.connect(user)}
            onKeyPair={async (keyPair) => {
              await api.keyPairDraft(ws.id, point, keyPair);
              setTest(null);
              setKeyStored(true);
            }}
          />
        ) : (
          <button type="button" className="btn btn-primary" disabled={!supported || (fabric && !fabricReady) || oauth.flow.kind === "waiting" || oauth.starting} onClick={() => void oauth.connect()}>
            {fabric ? "Se connecter avec Microsoft" : connected ? "Reconnecter avec OAuth" : "S'authentifier avec OAuth"}
          </button>
        )}
        <button type="button" className="btn btn-secondary" disabled={!supported || busy || (google && !googleReady) || (fabric && !fabricReady)} onClick={() => void runTest()}>
          Tester la connexion
        </button>
        {oauth.flow.kind === "waiting" && (
          <p className="muted" role="status">
            Terminez la connexion dans le navigateur : l'état se met à jour ici.{" "}
            <button type="button" className="btn btn-neutral btn-sm" onClick={() => void oauth.abandon()}>
              Annuler la connexion
            </button>
          </p>
        )}
        {oauth.flow.kind === "waiting" && (
          <p className="muted">
            Les champs sont verrouillés le temps de la connexion : « Annuler la connexion » les libère.
          </p>
        )}
        {connected && (
          <p className="tone-ok" role="status">
            {keyStored
              ? `Clé enregistrée : la passphrase est dans votre coffre, sous ${id}.`
              : snowflake
                ? `Connecté : la session SSO est rangée dans votre coffre, sous ${id}.`
                : `Connecté : le token est rangé dans votre coffre, sous ${id}.`}
          </p>
        )}
        {oauth.flow.kind === "failed" && (
          <div className="connections-failure">
            <span className="field-error" role="alert">
              {oauth.flow.error.title} : {oauth.flow.error.text}
            </span>
          </div>
        )}
        {test && (
          <p className={`tone-${test.tone}`} role="status">
            {test.text}
          </p>
        )}
        {failure && (
          <Banner tone="bad" title={failure.title}>
            {failure.text}
          </Banner>
        )}
        <p className="field-hint">
          L'authentification passe par le flux natif de la plateforme. Le token obtenu est rangé dans votre coffre local, sous l'espace {ws.name}.
        </p>

        </>}
        <div className="field">
          <label htmlFor="ap-justification">Justification</label>
          <textarea id="ap-justification" rows={2} value={justification} onChange={(event) => setJustification(event.target.value)} />
        </div>
        <button type="submit" className="btn btn-neutral" disabled={busy || !justification.trim() || (google && !googleReady) || (fabric && !fabricReady) || unchanged}>
          {editing ? "Proposer la modification" : "Proposer le point d'accès"}
        </button>
        <p className="field-hint">La déclaration passe par une proposition sur access_points.yaml, validée par un référent d'espace.</p>
        {declared && (
          <p className="tone-ok" role="status">
            Proposition n° {declared.id} ouverte.{" "}
            <a href={href.view(ws.id, "propositions", { n: String(declared.id), status: "open", domain: "tous" })}>Voir la proposition</a>
          </p>
        )}
      </form>
      {storedDrafts.kind === "ready" && storedDrafts.value.length > 0 && (
        <section aria-label="Identifiants de brouillon non déclarés">
          <h3 className="section-label">Connexions de brouillon à nettoyer</h3>
          <p className="field-hint">Ces identifiants sont encore dans votre coffre et ne correspondent à aucun point d'accès déclaré.</p>
          <ul>
            {storedDrafts.value.map((entry) => (
              <li key={entry.id}>
                <span className="mono">{entry.id}</span> · {entry.host}{" "}
                <button type="button" className="btn btn-secondary" disabled={busy}
                  onClick={() => void forgetDraft(entry.id)}>Oublier</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}

function RemovalPanel({ ws, connection, onCancel }: { ws: Workspace; connection: Connection; onCancel: () => void }) {
  const titleId = useId();
  const [justification, setJustification] = useState("");
  const [result, setResult] = useState<{ id: number; title: string } | null>(null);
  const [failure, setFailure] = useState<Explained | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!justification.trim()) return;
    setBusy(true); setFailure(null);
    try { setResult(await api.removeAccessPoint(ws.id, connection.access_point, justification.trim())); }
    catch (error) { setFailure(explain(error)); }
    finally { setBusy(false); }
  }
  return <aside className="card connections-panel" aria-labelledby={titleId}>
    <h2 id={titleId}>Retirer le point d'accès {connection.access_point} ?</h2>
    <p>Une proposition retire ce point d'accès. Les tokens rangés sur ce poste seront effacés une fois la proposition fusionnée.</p>
    <form className="form connections-form" onSubmit={(event) => void submit(event)}>
      <label htmlFor="removal-justification">Justification</label>
      <textarea id="removal-justification" value={justification} onChange={(event) => setJustification(event.target.value)} />
      <button className="btn btn-danger" type="submit" disabled={busy || !justification.trim() || !!result}>Proposer le retrait</button>
      <button className="btn btn-neutral" type="button" onClick={onCancel}>Annuler</button>
      {failure && <Banner tone="bad" title={failure.title}>{failure.text}</Banner>}
      {result && <p className="tone-ok" role="status">Proposition n° {result.id} ouverte. <a href={href.view(ws.id, "propositions", { n: String(result.id), status: "open", domain: "tous" })}>Voir la proposition</a></p>}
    </form>
  </aside>;
}
