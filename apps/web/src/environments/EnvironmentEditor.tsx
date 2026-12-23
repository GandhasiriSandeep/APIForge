import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { CloseIcon } from "../layout/icons";
import { api, type Environment, type EnvironmentContent } from "../lib/api";
import { environmentsKey } from "./use-environments";

/** `value` is undefined for a stored secret that has not been typed over. */
type Row = { id?: number; key: string; value?: string; isSecret: boolean };
export type EnvironmentDraft = { name: string; variables: Row[] };

type Props = {
  token: string;
  environment: Environment;
  draft: EnvironmentDraft | undefined;
  onDraft: (draft: EnvironmentDraft | undefined) => void;
};

const BLANK: Row = { key: "", value: "", isSecret: false };

export function EnvironmentEditor({ token, environment, draft, onDraft }: Props) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirming, setConfirming] = useState(false);
  const { canEdit } = environment;
  const shown = draft ?? toDraft(environment);

  const updateList = (change: (all: Environment[]) => Environment[]) =>
    queryClient.setQueryData<Environment[]>(environmentsKey, (all = []) => change(all));
  const save = useMutation({
    mutationFn: (content: EnvironmentContent) => api.saveEnvironment(token, environment.id, content),
    onSuccess: (saved) => {
      updateList((all) => all.map((e) => (e.id === saved.id ? saved : e)));
      onDraft(undefined);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.deleteEnvironment(token, environment.id),
    onSuccess: () => {
      onDraft(undefined);
      void navigate("/environments");
      updateList((all) => all.filter((e) => e.id !== environment.id));
    },
  });

  function editRow(index: number, patch: Partial<Row>) {
    const variables = [...shown.variables];
    variables[index] = { ...(variables[index] ?? BLANK), ...patch };
    onDraft({ ...shown, variables });
  }
  /** Emptying the field of a stored secret means "keep it", not "store nothing". */
  const typed = (row: Row, value: string) => (value === "" && row.isSecret && isStoredSecret(environment, row) ? undefined : value);

  const error = save.error ?? remove.error;
  const rows = canEdit ? [...shown.variables, BLANK] : shown.variables;
  return (
    <main className="env-editor">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate({ name: shown.name, variables: shown.variables.filter((v) => v.key || v.value) });
        }}
      >
        <div className="env-title">
          <input
            aria-label="Environment name"
            required
            maxLength={255}
            disabled={!canEdit}
            value={shown.name}
            onChange={(e) => onDraft({ ...shown, name: e.target.value })}
          />
          {canEdit && (
            <>
              {confirming ? (
                <>
                  <button type="button" className="button" onClick={() => remove.mutate()} disabled={remove.isPending}>
                    Delete for good
                  </button>
                  <button type="button" className="button quiet" onClick={() => setConfirming(false)}>
                    Keep
                  </button>
                </>
              ) : (
                <button type="button" className="button quiet" onClick={() => setConfirming(true)}>
                  Delete
                </button>
              )}
              <button className="button primary" disabled={!draft || save.isPending}>
                Save
              </button>
            </>
          )}
        </div>
        {error && <p role="alert">{error.message}</p>}
        <p className="muted">
          {canEdit ? "A secret is stored encrypted. APIForge does not show it again, but anyone who can use this environment can send it in a request." : "You can use this environment but not change it."}
        </p>
        <table className="params">
          <thead>
            <tr>
              <th className="secret">Secret</th>
              <th>Variable</th>
              <th>Value</th>
              <th aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const label = `Variable ${i + 1}`;
              const isNew = i === shown.variables.length;
              return (
                <tr key={i}>
                  <td className="secret">
                    <input type="checkbox" aria-label={`${label} is secret`} disabled={!canEdit} checked={row.isSecret} onChange={(e) => editRow(i, { isSecret: e.target.checked })} />
                  </td>
                  <td>
                    <input aria-label={`${label} key`} placeholder={isNew ? "Variable" : ""} disabled={!canEdit} spellCheck={false} value={row.key} onChange={(e) => editRow(i, { key: e.target.value })} />
                  </td>
                  <td>
                    <input
                      aria-label={`${label} value`}
                      type={row.isSecret ? "password" : "text"}
                      autoComplete="new-password"
                      placeholder={isNew ? "Value" : row.value === undefined ? (row.isSecret ? "••••••••" : "Type the value again") : ""}
                      disabled={!canEdit}
                      spellCheck={false}
                      value={row.value ?? ""}
                      onChange={(e) => editRow(i, { value: typed(row, e.target.value) })}
                    />
                  </td>
                  <td>
                    {canEdit && !isNew && (
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`Remove ${label.toLowerCase()}`}
                        onClick={() => onDraft({ ...shown, variables: shown.variables.filter((_, j) => j !== i) })}
                      >
                        <CloseIcon />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </form>
    </main>
  );
}

function toDraft({ name, variables }: Environment): EnvironmentDraft {
  return { name, variables: variables.map((v) => ({ ...v, value: v.value ?? undefined })) };
}

function isStoredSecret(environment: Environment, row: Row) {
  return environment.variables.some((v) => v.id === row.id && v.isSecret);
}
