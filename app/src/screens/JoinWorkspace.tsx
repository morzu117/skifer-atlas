import { useRef, useState, type FormEvent } from "react";
import { ApiError, api, type Workspace } from "../api";
import { Banner } from "../components/Banner";
import { Drawer } from "../components/Drawer";
import { Field } from "../components/Field";
import { GitHubConnect } from "../components/GitHubConnect";
import { explain, type Explained } from "../messages";
import { InitializeWorkspace } from "./InitializeWorkspace";

// Rejoindre un espace par l'adresse de son dépôt : clone, lecture d'atlas.yaml, rôle
// donné par governance.yaml (plan 0005). Un dépôt GitHub privé demande d'abord une
// connexion GitHub (plan 0025) : son jeton sert au clonage, puis va au coffre de l'espace.

export const isGitHubHttps = (url: string) => /^https:\/\/github\.com\/[^/]+\/[^/]+/.test(url.trim());
export function JoinWorkspace({ onClose, onJoined }: { onClose: () => void; onJoined: (ws: Workspace) => void }) {
  const [url, setUrl] = useState("");
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<Explained | null>(null);
  const [pending, setPending] = useState(false);
  const [needsGitHub, setNeedsGitHub] = useState(false);
  const [flow, setFlow] = useState<string>();
  const [canInitialize, setCanInitialize] = useState(false);
  const [initializing, setInitializing] = useState(false);
  const initialization = useRef<{ initialize: (flow?: string) => Promise<void> }>(null);

  function showFailure(failure: unknown) {
    const github = failure instanceof ApiError && ["host_auth_failed", "clone_failed"].includes(failure.code) && isGitHubHttps(url);
    const message = explain(failure);
    setNeedsGitHub(github);
    setError(github && failure instanceof ApiError
      ? { ...message, text: failure.code === "host_auth_failed"
        ? "Connectez-vous à GitHub ci-dessous : l'opération reprendra ensuite."
        : `${message.text} Si le dépôt est privé, connectez-vous à GitHub : le clonage reprendra ensuite.` }
      : message);
  }

  async function join(githubFlow?: string) {
    if (pending) return;
    setError(null);
    setPending(true);
    setCanInitialize(false);
    try {
      onJoined(await api.joinWorkspace(url.trim(), githubFlow));
    } catch (failure) {
      showFailure(failure);
      setCanInitialize(failure instanceof ApiError && failure.code === "invalid_workspace" &&
        failure.issues.some((issue) => typeof issue === "object" && issue !== null && "reason" in issue && issue.reason === "missing_atlas_yaml"));
    } finally {
      setPending(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMissing(!url.trim());
    if (!url.trim()) return;
    await join(flow);
  }

  return (
    <Drawer title="Rejoindre un espace" onClose={onClose} busy={pending}>
      <form className="form" onSubmit={submit} noValidate>
        <Field
          label="Adresse du dépôt"
          id="join-url"
          required
          error={missing ? "L'adresse du dépôt est requise." : undefined}
          hint="HTTPS, SSH ou chemin d'un dépôt local, sans identifiant dans l'adresse."
        >
          <input className="mono" value={url} onChange={(e) => {
            setUrl(e.target.value);
            setCanInitialize(false);
            setInitializing(false);
            setFlow(undefined);
          }} disabled={pending} />
        </Field>
        {pending && (
          <div className="progress" role="status">
            <span className="progress-bar" aria-hidden="true" />
            {initializing ? "Initialisation du dépôt…" : "Clonage du dépôt…"}
          </div>
        )}
        {error && (
          <Banner tone="bad" title={error.title}>
            {error.text}
          </Banner>
        )}
        {needsGitHub && !pending && <GitHubConnect primary onConnected={(value) => {
          setFlow(value);
          if (initializing) void initialization.current?.initialize(value);
          else void join(value);
        }} />}
        {canInitialize && !initializing && (
          <button type="button" className="btn btn-secondary" onClick={() => setInitializing(true)}>
            Initialiser ce dépôt comme espace
          </button>
        )}
        <button type="submit" className="btn btn-primary" disabled={pending}>
          Cloner et ouvrir
        </button>
      </form>
      <InitializeWorkspace
        ref={initialization}
        url={url}
        active={initializing}
        flow={flow}
        pending={pending}
        onStart={() => {
          setPending(true);
          setError(null);
          setNeedsGitHub(false);
        }}
        onFailure={showFailure}
        onFinish={() => setPending(false)}
      />
    </Drawer>
  );
}
