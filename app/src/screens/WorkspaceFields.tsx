import { useState } from "react";
import { Field } from "../components/Field";
import { slugify, WORKSPACE_ID } from "../format";

export function useWorkspaceFields() {
  const [name, setName] = useState("");
  const [id, setId] = useState("");
  const [idTouched, setIdTouched] = useState(false);
  const [sector, setSector] = useState("");
  const [entities, setEntities] = useState("");

  function changeName(value: string) {
    setName(value);
    if (!idTouched) setId(slugify(value));
  }

  function changeId(value: string) {
    setIdTouched(true);
    setId(value);
  }

  function validate() {
    return {
      name: !name.trim() ? "Le nom est requis." : undefined,
      id: !WORKSPACE_ID.test(id) ? "De 2 à 64 caractères : minuscules, chiffres et tirets, sans tiret au début." : undefined,
    };
  }

  function values() {
    return { id, name: name.trim(), sector: sector.trim(), entities: entities.split(",").map((e) => e.trim()).filter(Boolean) };
  }

  return { name, id, sector, entities, changeName, changeId, setSector, setEntities, validate, values };
}

type WorkspaceFieldsState = ReturnType<typeof useWorkspaceFields>;

export function WorkspaceFields({ fields, prefix, errors, disabled }: {
  fields: WorkspaceFieldsState;
  prefix: string;
  errors: { name?: string; id?: string };
  disabled?: boolean;
}) {
  return (
    <>
      <Field label="Nom" required error={errors.name} id={`${prefix}-name`}>
        <input value={fields.name} disabled={disabled} onChange={(e) => fields.changeName(e.target.value)} />
      </Field>
      <Field label="Identifiant" required error={errors.id} id={`${prefix}-id`} hint="Dans l'URL et le nom du dossier.">
        <input className="mono" value={fields.id} disabled={disabled} onChange={(e) => fields.changeId(e.target.value)} />
      </Field>
      <Field label="Secteur" id={`${prefix}-sector`}>
        <input value={fields.sector} disabled={disabled} onChange={(e) => fields.setSector(e.target.value)} />
      </Field>
      <Field label="Entités" id={`${prefix}-entities`} hint="Séparées par des virgules, ex. nordis-fr, nordis-de.">
        <input className="mono" value={fields.entities} disabled={disabled} onChange={(e) => fields.setEntities(e.target.value)} />
      </Field>
    </>
  );
}
