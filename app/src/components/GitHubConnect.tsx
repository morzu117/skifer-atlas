import { useEffect, useRef, useState } from "react";
import { api, type GitHubDevice } from "../api";
import { openExternal } from "../external";
import { explain } from "../messages";

// Connexion GitHub par le device flow (plan 0025, ADR 0029) : Atlas affiche un code, que
// l'on saisit sur GitHub depuis le navigateur. Aucun champ ne reçoit de jeton : le
// serveur le range lui-même au coffre de l'espace, ou le garde pour l'adhésion.

type State =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "waiting"; device: GitHubDevice; interval: number; polls: number; failures: number; startedAt: number }
  | { kind: "failed"; text: string };

// Sondages en échec de suite (coupure brève) tolérés avant d'abandonner : le code reste valide.
const MAX_POLL_FAILURES = 3;
const DEFAULT_FAILURE = "La connexion à GitHub a échoué : recommencer.";

const FAILURES: Record<string, string> = {
  denied: "La connexion a été refusée sur GitHub.",
  expired: "Le code a expiré avant d'être saisi : recommencer.",
  store_failed: "Le jeton GitHub n'a pas pu être enregistré dans le coffre. Vérifiez le trousseau du système, puis recommencez la connexion.",
};

export function GitHubConnect({
  workspace,
  label = "Se connecter à GitHub",
  primary = false,
  onConnected,
}: {
  /** Espace dont le coffre reçoit le jeton ; absent pour rejoindre un dépôt privé. */
  workspace?: string;
  label?: string;
  primary?: boolean;
  onConnected: (flow: string, account: string | null) => void;
}) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const latest = useRef(onConnected);
  latest.current = onConnected;

  const flow = state.kind === "waiting" ? state.device.flow : null;
  const interval = state.kind === "waiting" ? state.interval : 0;
  const polls = state.kind === "waiting" ? state.polls : 0;
  useEffect(() => {
    if (!flow) return;
    let alive = true;
    // GitHub fixe le rythme (`interval`, en secondes) ; le serveur le fait respecter.
    const timer = setTimeout(async () => {
      try {
        const polled = await api.pollGitHub(flow);
        if (!alive) return;
        if (polled.status === "connected") {
          setState({ kind: "idle" });
          latest.current(flow, polled.account ?? null);
        } else if (polled.status === "pending") {
          setState((s) => (s.kind === "waiting" ? { ...s, interval: polled.interval, polls: s.polls + 1, failures: 0 } : s));
        } else {
          setState({ kind: "failed", text: FAILURES[polled.status] ?? DEFAULT_FAILURE });
        }
      } catch (reason) {
        if (!alive) return;
        // Une coupure passagère ne perd pas le code : on réessaie, sauf s'il a expiré ou si
        // les échecs s'enchaînent.
        setState((s) => {
          if (s.kind !== "waiting") return s;
          if (Date.now() - s.startedAt >= s.device.expires_in * 1000) return { kind: "failed", text: FAILURES.expired };
          if (s.failures + 1 >= MAX_POLL_FAILURES) return { kind: "failed", text: explain(reason).text };
          return { ...s, polls: s.polls + 1, failures: s.failures + 1 };
        });
      }
    }, Math.max(interval, 1) * 1000);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [flow, interval, polls]);

  async function start() {
    setState({ kind: "starting" });
    setCopied(false);
    setActionError(null);
    try {
      const device = await api.startGitHub(workspace);
      setState({ kind: "waiting", device, interval: device.interval, polls: 0, failures: 0, startedAt: Date.now() });
    } catch (reason) {
      setState({ kind: "failed", text: explain(reason).text });
    }
  }

  async function copy(code: string) {
    setActionError(null);
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false);
      setActionError("Impossible de copier le code. Sélectionnez-le et copiez-le manuellement.");
    }
  }

  async function openGitHub(url: string) {
    setActionError(null);
    try {
      await openExternal(url);
    } catch {
      setActionError("Impossible d'ouvrir GitHub. Ouvrez l'adresse indiquée dans votre navigateur.");
    }
  }

  if (state.kind === "waiting") {
    const { device } = state;
    return (
      <div className="github-device" role="group" aria-label="Connexion à GitHub">
        <p>Saisissez ce code sur GitHub, puis autorisez Skifer Atlas :</p>
        <p className="github-code mono" aria-label={`Code : ${device.user_code.split("").join(" ")}`}>
          {device.user_code}
        </p>
        <div className="github-device-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void openGitHub(device.verification_uri)}>
            Ouvrir GitHub
          </button>
          <button type="button" className="btn btn-neutral btn-sm" onClick={() => void copy(device.user_code)}>
            {copied ? "Code copié" : "Copier le code"}
          </button>
          <button type="button" className="link-button" onClick={() => setState({ kind: "idle" })}>
            Annuler
          </button>
        </div>
        {actionError && <span className="field-error" role="alert">{actionError}</span>}
        <span className="muted" role="status">
          En attente de l'autorisation sur {device.verification_uri.replace(/^https:\/\//, "")}…
        </span>
      </div>
    );
  }

  return (
    <div className="github-device">
      <button
        type="button"
        className={`btn btn-sm ${primary ? "btn-primary" : "btn-secondary"}`}
        disabled={state.kind === "starting"}
        onClick={() => void start()}
      >
        {label}
      </button>
      {state.kind === "failed" && (
        <span className="field-error" role="alert">
          {state.text}
        </span>
      )}
    </div>
  );
}
