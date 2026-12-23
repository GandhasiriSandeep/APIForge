import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { api, type RequestContent, type VersionComment, type VersionSummary } from "../lib/api";
import { compare } from "./compare";

type Props = {
  token: string;
  requestId: number;
  onOpenVersion: (content: RequestContent) => void;
  openError: string | null;
  onClose: () => void;
};

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const formatTime = (iso: string) => when.format(new Date(iso));

export function VersionsView({ token, requestId, onOpenVersion, openError, onClose }: Props) {
  // Always looked up again: a teammate may have saved since this was last open.
  const versions = useQuery({ queryKey: ["versions", requestId], queryFn: () => api.versions(token, requestId) });
  const [chosen, setChosen] = useState<number>();
  const list = versions.data ?? [];
  const current = list.find((v) => v.number === chosen) ?? list[0];

  return (
    <main className="detail versions">
      <div className="versions-head">
        <h1>Versions</h1>
        <button className="button" onClick={onClose}>
          Back to the request
        </button>
      </div>
      {versions.isError && <p role="alert">{versions.error.message}</p>}
      {openError && <p role="alert">{openError}</p>}
      {versions.isPending && <p className="muted">Loading…</p>}
      {current && (
        <div className="versions-body">
          <ol className="version-list">
            {list.map((v) => (
              <li key={v.number}>
                <button aria-pressed={v === current} onClick={() => setChosen(v.number)}>
                  <strong>Version {v.number}</strong> {v.isBreakingChange && <span className="breaking">Breaking</span>}
                  <span className="version-comment">{v.comment}</span>
                  <span className="muted">
                    {v.createdBy}, {formatTime(v.createdAt)}
                    {v.commentCount > 0 && `, ${v.commentCount} ${v.commentCount === 1 ? "comment" : "comments"}`}
                  </span>
                </button>
              </li>
            ))}
          </ol>
          <VersionDetail key={current.number} token={token} requestId={requestId} version={current} all={list} onOpenVersion={onOpenVersion} />
        </div>
      )}
    </main>
  );
}

function useVersion(token: string, requestId: number, number: number | undefined) {
  return useQuery({ queryKey: ["version", requestId, number], queryFn: () => api.version(token, requestId, number!), enabled: number !== undefined });
}

type DetailProps = { token: string; requestId: number; version: VersionSummary; all: VersionSummary[]; onOpenVersion: (content: RequestContent) => void };

function VersionDetail({ token, requestId, version, all, onOpenVersion }: DetailProps) {
  const others = all.filter((v) => v.number !== version.number);
  const [otherNumber, setOther] = useState(others.find((v) => v.number < version.number)?.number);
  const shown = useVersion(token, requestId, version.number);
  const other = useVersion(token, requestId, otherNumber);
  const error = shown.error ?? other.error;

  return (
    <section className="version-detail" aria-label={`Version ${version.number}`}>
      <div className="detail-form">
        {others.length > 0 && (
          <>
            <label htmlFor="compare-with">Compare version {version.number} with</label>
            <select id="compare-with" value={otherNumber ?? ""} onChange={(e) => setOther(e.target.value ? Number(e.target.value) : undefined)}>
              {otherNumber === undefined && <option value="">Choose a version</option>}
              {others.map((v) => (
                <option key={v.number} value={v.number}>
                  Version {v.number}
                </option>
              ))}
            </select>
          </>
        )}
        {shown.data && (
          <button className="button" onClick={() => onOpenVersion(shown.data.content)}>
            Open version {version.number} in a new tab
          </button>
        )}
      </div>
      {error && <p role="alert">{error.message}</p>}
      {version.number === 1 && otherNumber === undefined && <p className="muted">This is the first version.</p>}
      {shown.data && (otherNumber === undefined || other.data) && (
        <Comparison
          before={other.data ? { number: otherNumber!, content: other.data.content } : undefined}
          after={{ number: version.number, content: shown.data.content }}
        />
      )}
      {shown.data && <Comments token={token} requestId={requestId} number={version.number} comments={shown.data.comments} />}
    </section>
  );
}

type Side = { number: number; content: RequestContent };

/** With nothing to compare to, shows the version itself. */
function Comparison({ before, after }: { before: Side | undefined; after: Side }) {
  const lines = useMemo(() => {
    // Read from the older to the newer version, whichever one was picked first.
    const [from, to] = before && before.number > after.number ? [after, before] : [before ?? after, after];
    return { from, to, list: compare(from.content, to.content) };
  }, [before, after]);
  const label = before ? `Changes from version ${lines.from.number} to version ${lines.to.number}` : `Contents of version ${after.number}`;
  const isSame = before && lines.list.every((l) => l.change === "same");

  return (
    <>
      <h2>{label}</h2>
      {isSame && <p className="muted">These versions send the same request.</p>}
      <pre className="comparison" aria-label={label} tabIndex={0}>
        {lines.list.map((line, i) => (
          <span key={i} data-change={line.change}>
            {{ same: "  ", added: "+ ", removed: "- " }[line.change] + line.text}
          </span>
        ))}
      </pre>
    </>
  );
}

function Comments({ token, requestId, number, comments }: { token: string; requestId: number; number: number; comments: VersionComment[] }) {
  const [body, setBody] = useState("");
  const queryClient = useQueryClient();
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () =>
      Promise.all([["version", requestId, number], ["versions", requestId]].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });

  return (
    <>
      <h2>Comments</h2>
      {change.isError && <p role="alert">{change.error.message}</p>}
      <ul className="comments">
        {comments.map((c) => (
          <li key={c.id}>
            <div>
              <strong>{c.author}</strong> <span className="muted">{formatTime(c.createdAt)}</span>
              {c.isMine && (
                <button className="button quiet" aria-label="Delete comment" disabled={change.isPending} onClick={() => change.mutate(() => api.deleteComment(token, requestId, number, c.id))}>
                  Delete
                </button>
              )}
            </div>
            <p>{c.body}</p>
          </li>
        ))}
      </ul>
      <form
        className="comment-form"
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate(() => api.addComment(token, requestId, number, body).then(() => setBody("")));
        }}
      >
        <label htmlFor="new-comment">Add a comment</label>
        <textarea id="new-comment" required maxLength={5000} rows={2} value={body} onChange={(e) => setBody(e.target.value)} />
        <button className="button" disabled={change.isPending || !body.trim()}>
          Comment
        </button>
      </form>
    </>
  );
}
