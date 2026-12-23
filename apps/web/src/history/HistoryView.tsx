import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { formatTime } from "../layout/format-time";
import { api, type HistoryDetails } from "../lib/api";
import { ResponseView } from "../response/ResponseView";
import { historyKey } from "./use-history";

type Props = { token: string; entryId: number; onOpen: (request: HistoryDetails["request"]) => void };

export function HistoryView({ token, entryId, onOpen }: Props) {
  // An entry never changes.
  const entry = useQuery({ queryKey: ["history-entry", entryId], queryFn: () => api.historyEntry(token, entryId), staleTime: Infinity });
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const remove = useMutation({
    mutationFn: () => api.deleteHistoryEntry(token, entryId),
    onSuccess: async () => {
      void navigate("/history");
      await queryClient.invalidateQueries({ queryKey: historyKey });
    },
  });
  const error = entry.error ?? remove.error;

  return (
    <main className="detail history-detail">
      {error && <p role="alert">{error.message}</p>}
      {entry.isPending && <p className="muted">Loading…</p>}
      {entry.data && (
        <>
          <Details entry={entry.data} />
          <div className="detail-form">
            <button className="button primary" onClick={() => onOpen(entry.data.request)}>
              Open in a new tab
            </button>
            <button className="button" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Delete from history
            </button>
          </div>
          <ResponseView run={{ state: "done", result: entry.data.result }} />
        </>
      )}
    </main>
  );
}

function Details({ entry }: { entry: HistoryDetails }) {
  const { method, url, executedAt, environments, variables, leftOut } = entry;
  return (
    <>
      <h1 className="history-title">
        <span className="method" data-method={method}>
          {method}
        </span>{" "}
        {url}
      </h1>
      <p className="muted">
        Sent {formatTime(executedAt)}
        {environments.length > 0 ? ` with ${environments.map((e) => `${e.name} (${e.scope})`).join(", ")}` : " without an environment"}
      </p>
      {leftOut.includes("credentials") && (
        <p className="warning">The credentials typed into this request were not kept. Enter them again before you send it, or use a secret variable.</p>
      )}
      {leftOut.includes("files") && <p className="warning">Only the names of the files were kept. Choose them again before you send it.</p>}
      {leftOut.includes("protos") && <p className="warning">The .proto files were too long to keep. Choose them again before you send it.</p>}
      {leftOut.includes("body") && <p className="warning">The body was too long to keep.</p>}
      {variables.length > 0 && (
        <table className="response-headers" aria-label="Variables used">
          <tbody>
            {variables.map((v) => (
              <tr key={v.key}>
                <th scope="row">{v.key}</th>
                <td>{v.value ?? <span className="muted">Secret, not shown</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
