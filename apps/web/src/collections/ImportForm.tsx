import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { environmentsKey } from "../environments/use-environments";
import { api, type ImportResult } from "../lib/api";
import { OwnerSelect, toTeamId } from "./OwnerSelect";
import { collectionsKey } from "./use-collections";

export function ImportForm({ token }: { token: string }) {
  const [owner, setOwner] = useState("personal");
  const queryClient = useQueryClient();
  const load = useMutation({
    mutationFn: async (file: File) => api.importPostman(token, toTeamId(owner), await readJson(file)),
    onSuccess: () => Promise.all([collectionsKey, environmentsKey].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });

  return (
    <details className="import">
      <summary>Import from Postman</summary>
      <div className="side-form">
        <p className="muted">In Postman, export the collection as Collection v2.1 and choose that file here.</p>
        <OwnerSelect token={token} label="Who can use the import" value={owner} onChange={setOwner} />
        <label htmlFor="import-file">Collection file</label>
        <input
          id="import-file"
          type="file"
          accept=".json,application/json"
          disabled={load.isPending}
          onChange={(e) => {
            const file = e.target.files?.[0];
            // Cleared so that the same file can be chosen again after a failure.
            e.target.value = "";
            if (file) load.mutate(file);
          }}
        />
        {load.isPending && <p className="muted">Importing…</p>}
        {load.isError && <p role="alert">{load.error.message}</p>}
        {load.data && <Result result={load.data} onDismiss={load.reset} />}
      </div>
    </details>
  );
}

function Result({ result, onDismiss }: { result: ImportResult; onDismiss: () => void }) {
  return (
    <div className="import-result" role="status" aria-label="Import result">
      <p>
        Imported {count(result.requestCount, "request")} and {count(result.folderCount, "folder")} into <strong>{result.name}</strong>.
      </p>
      {result.environmentName && (
        <p>
          Its variables are in the new environment <strong>{result.environmentName}</strong>. Choose it before you send.
        </p>
      )}
      {result.warnings.length > 0 && (
        <>
          <p className="warning">Check these:</p>
          <ul>
            {result.warnings.map((w) => (
              <li key={w.message}>
                {w.message}.{w.requests.length > 0 && <span className="muted"> {w.requests.join(", ")}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="button" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

async function readJson(file: File): Promise<unknown> {
  // The server's limit. Without this check the person would only see a proxy error.
  if (file.size > 10_000_000) throw new Error("This file is larger than 10 MB, which is the most that can be imported.");
  try {
    return JSON.parse(await file.text());
  } catch {
    throw new Error("This is not a JSON file. In Postman, choose Export and then Collection v2.1.");
  }
}
