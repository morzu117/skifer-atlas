import { forwardRef, useEffect, useImperativeHandle, useState, type FormEvent } from "react";
import { api, type InitializationResult } from "../api";
import { Banner } from "../components/Banner";
import { openExternal } from "../external";
import { useWorkspaceFields, WorkspaceFields } from "./WorkspaceFields";

export const InitializeWorkspace = forwardRef<{ initialize: (flow?: string) => Promise<void> }, {
  url: string;
  active: boolean;
  flow?: string;
  pending: boolean;
  onStart: () => void;
  onFailure: (failure: unknown) => void;
  onFinish: () => void;
}>(function InitializeWorkspace({ url, active, flow, pending, onStart, onFailure, onFinish }, ref) {
  const fields = useWorkspaceFields();
  const [validated, setValidated] = useState(false);
  const [result, setResult] = useState<InitializationResult | null>(null);

  async function initialize(githubFlow = flow) {
    if (pending) return;
    setValidated(true);
    const errors = fields.validate();
    if (errors.name || errors.id) return;
    onStart();
    try {
      setResult(await api.initializeWorkspace(url.trim(), fields.values(), githubFlow));
    } catch (failure) {
      onFailure(failure);
    } finally {
      onFinish();
    }
  }

  useImperativeHandle(ref, () => ({ initialize }));
  useEffect(() => setResult(null), [url]);

  function submit(event: FormEvent) {
    event.preventDefault();
    void initialize();
  }

  if (!active) return null;

  if (result) {
    return (
      <Banner tone="info" title={result.created ? "Pull request créée" : "Pull request existante"}>
        <a href={result.pull_request.url} onClick={(event) => {
          event.preventDefault();
          void openExternal(result.pull_request.url);
        }}>Ouvrir la pull request</a> Fusionnez-la sur GitHub, puis cliquez « Cloner et ouvrir ».
      </Banner>
    );
  }

  return (
    <form className="form" noValidate onSubmit={submit}>
      <WorkspaceFields fields={fields} prefix="init" errors={validated ? fields.validate() : {}} disabled={pending} />
      <button type="submit" className="btn btn-primary" disabled={pending}>
        Proposer l'initialisation
      </button>
    </form>
  );
});
