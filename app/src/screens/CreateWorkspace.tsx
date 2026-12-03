import { useState, type FormEvent } from "react";
import { api, ApiError, type Workspace } from "../api";
import { AttachRemote, canReset } from "../components/AttachRemote";
import { Banner } from "../components/Banner";
import { Drawer } from "../components/Drawer";
import { Field } from "../components/Field";
import { Icon } from "../components/Icon";
import { explain, type Explained } from "../messages";
import { useWorkspaceFields, WorkspaceFields } from "./WorkspaceFields";

type Errors = { name?: string; id?: string; form?: Explained; remote?: Explained & { code?: string } };

// Formulaire non maquetté (guide 7) : nom, identifiant dérivé et modifiable, secteur,
// entités, dépôt distant facultatif. Le créateur devient référent de l'espace.
export function CreateWorkspace({ onClose, onCreated }: { onClose: () => void; onCreated: (ws: Workspace) => void }) {
  const fields = useWorkspaceFields();
  const [remote, setRemote] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<Workspace | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found: Errors = fields.validate();
    setErrors(found);
    if (found.name || found.id) return;
    setPending(true);
    try {
      const workspace = await api.createWorkspace(fields.values());
      if (remote.trim()) {
        try {
          await api.setRemote(workspace.id, remote.trim());
        } catch (error) {
          setCreated(workspace);
          setErrors({ remote: { ...explain(error), code: error instanceof ApiError ? error.code : undefined } });
          return;
        }
      }
      onCreated(workspace);
    } catch (error) {
      if (error instanceof ApiError && error.code === "workspace_exists") {
        setErrors({ id: explain(error).text });
      } else {
        setErrors({ form: explain(error) });
      }
    } finally {
      setPending(false);
    }
  }

  // L'espace existe, seul le dépôt n'a pas suivi : on le rattache ici, en reprenant l'adresse.
  if (created && errors.remote) {
    return (
      <Drawer title="Créer un espace" onClose={onClose}>
        <div className="form">
          <Banner
            tone="warn"
            title="Espace créé, dépôt distant non rattaché"
            action={
              <button type="button" className="btn btn-secondary" onClick={() => onCreated(created)}>
                Ouvrir l'espace
              </button>
            }
          >
            {/* Un refus qui se réinitialise est détaillé, avec son bouton, dans le groupe ci-dessous. */}
            {canReset(errors.remote.code) ? "" : `${errors.remote.title} : ${errors.remote.text} `}Réessayez ci-dessous, ou rattachez-le plus tard depuis l'administration.
          </Banner>
          <AttachRemote
            ws={created}
            initialUrl={remote.trim()}
            initialError={canReset(errors.remote.code) ? errors.remote : undefined}
            onAttached={onCreated}
            onReset={() => setErrors({ remote: { title: "Dépôt distant non rattaché", text: "Le rattachement a été réinitialisé." } })}
          />
        </div>
      </Drawer>
    );
  }

  return (
    <Drawer title="Créer un espace" onClose={onClose} busy={pending}>
      <form className="form" onSubmit={submit} noValidate>
        <WorkspaceFields fields={fields} prefix="ws" errors={errors} />
        <Field label="Dépôt distant" id="ws-remote" hint="Facultatif : un dépôt vide, rattachable plus tard depuis l'administration.">
          <input className="mono" value={remote} onChange={(e) => setRemote(e.target.value)} />
        </Field>
        {errors.form && <Banner tone="bad" title={errors.form.title}>{errors.form.text}</Banner>}
        <button type="submit" className="btn btn-primary" disabled={pending}>
          <Icon name="plus" className="icon-sm" />
          {pending ? "Création…" : "Créer l'espace"}
        </button>
      </form>
    </Drawer>
  );
}
