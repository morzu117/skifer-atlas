import { useEffect, useRef, useState } from "react";
import { ApiError, api, type RemovalPreview, type RemovalResult, type Workspace } from "../api";
import { Banner } from "../components/Banner";
import { Drawer } from "../components/Drawer";
import { Field } from "../components/Field";
import { plural } from "../format";
import { explain, type Explained } from "../messages";

export function RemoveWorkspace({ workspace, onClose, onRemoved }: { workspace: Workspace; onClose: () => void; onRemoved: (result: RemovalResult, platforms: Record<string, string>) => void }) {
  const [preview, setPreview] = useState<RemovalPreview | null>(null);
  const [error, setError] = useState<Explained | null>(null);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const confirmation = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    api.removal(workspace.id).then((value) => { if (active) setPreview(value); }).catch((failure) => { if (active) setError(explain(failure)); });
    return () => { active = false; };
  }, [workspace.id]);
  useEffect(() => {
    if (preview?.losses) confirmation.current?.focus();
  }, [preview?.losses]);
  useEffect(() => {
    if (!preview?.busy || pending) return;
    let active = true;
    let fetching = false;
    const timer = window.setInterval(() => {
      if (fetching) return;
      fetching = true;
      api.removal(workspace.id).then((value) => {
        if (active) { setPreview(value); setError(null); }
      }).catch((failure) => { if (active) setError(explain(failure)); })
        .finally(() => { fetching = false; });
    }, 2000);
    return () => { active = false; window.clearInterval(timer); };
  }, [workspace.id, preview?.busy, pending]);
  async function remove() {
    setPending(true);
    setError(null);
    try { onRemoved(await api.removeWorkspace(workspace.id, name), preview?.credential_platforms ?? {}); }
    catch (failure) {
      setError(explain(failure));
      if (failure instanceof ApiError && failure.code === "workspace_busy") {
        setPreview((current) => current && { ...current, busy: true });
      } else if (failure instanceof ApiError && failure.code === "confirmation_required") {
        try { setPreview(await api.removal(workspace.id)); } catch { /* l'erreur initiale reste affichée */ }
      }
    }
    finally { setPending(false); }
  }
  return <Drawer title={`Retirer « ${workspace.name} » de ce poste ?`} onClose={onClose} busy={pending}>
    <div className="form">
      {!preview && !error && <p role="status">Chargement de l'aperçu…</p>}
      {error && <Banner tone="bad" title={error.title}>{error.text}</Banner>}
      {preview && <>
        <p>Le dossier local, les tokens et les clefs ({preview.credentials.length}) seront effacés de ce poste.</p>
        {preview.git_remote && <p>Le dépôt {preview.git_remote} n'est pas modifié ; l'espace reste rejoignable depuis « Rejoindre un espace ».</p>}
        {preview.losses && <Banner tone="warn" title="Pertes lors du retrait">
          {preview.unpushed_commits > 0 && <span>{plural(preview.unpushed_commits, "commit non poussé", "commits non poussés")}. </span>}
          {preview.drafts.length > 0 && <span>{plural(preview.drafts.length, "brouillon non soumis", "brouillons non soumis")} : {preview.drafts.map((draft) => draft.label).join(", ")}. </span>}
          {!preview.attached && <span>Cet espace n'a jamais été rattaché à un dépôt : son historique sera perdu.</span>}
        </Banner>}
        {preview.busy && <Banner tone="warn" title="Espace en cours d'utilisation">Une synchronisation ou une comparaison est en cours. Réessayez quand elle sera terminée.</Banner>}
        {preview.losses && <Field id="removal-name" label="Tapez le nom de l'espace pour confirmer"><input ref={confirmation} value={name} onChange={(event) => setName(event.target.value)} disabled={pending} /></Field>}
      </>}
      <div className="actions">
        <button type="button" className="btn btn-neutral" disabled={pending} onClick={onClose}>Annuler</button>
        <button type="button" className="btn btn-danger" disabled={pending || !preview || preview.busy || (preview.losses && name !== preview.name)} onClick={() => void remove()}>Retirer de ce poste</button>
      </div>
    </div>
  </Drawer>;
}
