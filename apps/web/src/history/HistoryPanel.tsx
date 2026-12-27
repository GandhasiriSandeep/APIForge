import { useMutation, useQueryClient } from "@tanstack/react-query";
import { NavLink, useNavigate } from "react-router";
import { ConfirmButton } from "../layout/ConfirmButton";
import { api, type HistoryEntry } from "../lib/api";
import { historyKey, useHistory } from "./use-history";
import { describeStatus } from "../response/format";

const DAY_MS = 24 * 60 * 60 * 1000;
const longDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function dayOf(iso: string) {
  const day = new Date(iso).toDateString();
  if (day === new Date().toDateString()) return "Today";
  if (day === new Date(Date.now() - DAY_MS).toDateString()) return "Yesterday";
  return longDate.format(new Date(iso));
}

export function HistoryPanel({ token }: { token: string }) {
  const history = useHistory(token);
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const clear = useMutation({
    mutationFn: () => api.clearHistory(token),
    onSuccess: async () => {
      void navigate("/history");
      await queryClient.resetQueries({ queryKey: historyKey });
    },
  });
  const entries = history.data?.pages.flatMap((p) => p.entries) ?? [];
  const days = Map.groupBy(entries, (e) => dayOf(e.executedAt));
  const error = history.error ?? clear.error;

  return (
    <>
      <h2>History</h2>
      <p className="muted">The requests you sent in the last 30 days. Only you can see them.</p>
      {error && <p role="alert">{error.message}</p>}
      {history.isPending && <p className="muted">Loading…</p>}
      {history.data && entries.length === 0 && <p className="muted">Nothing here yet. Send a request and it appears here.</p>}
      {[...days].map(([day, list]) => (
        <section key={day} className="history-day">
          <h3>{day}</h3>
          <ul className="side-list">
            {list.map((e) => (
              <Entry key={e.id} entry={e} />
            ))}
          </ul>
        </section>
      ))}
      {history.hasNextPage && (
        <button className="button" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
          Show older
        </button>
      )}
      {entries.length > 0 && <ConfirmButton label="Clear history" confirmLabel="Delete everything" disabled={clear.isPending} onConfirm={clear.mutate} />}
    </>
  );
}

function Entry({ entry: { id, method, url, status } }: { entry: HistoryEntry }) {
  const shown = status === null ? { text: "Failed", color: "5" } : describeStatus(method === "GRPC", status);
  return (
    <li>
      <NavLink to={`/history/${id}`} className="history-entry" title={url}>
        <span className="method" data-method={method}>
          {method}
        </span>{" "}
        <span className="history-url">{url}</span>{" "}
        <span className="status" data-class={shown.color}>
          {shown.text}
        </span>
      </NavLink>
    </li>
  );
}
