import { useMemo, useState } from "react";
import type { RunResponse } from "../lib/api";
import type { Run } from "../requests/use-runs";
import { describeStatus, formatBytes, formatJson } from "./format";

// More text than this makes the page sluggish.
const MAX_SHOWN = 500_000;

export function ResponseView({ run }: { run: Run | undefined }) {
  return (
    <section className="response" aria-label="Response">
      {run?.state === "done" && run.result.outcome === "response" ? (
        <Received response={run.result} />
      ) : (
        <>
          <h2>Response</h2>
          {!run && <p className="muted">Send the request to see the response here.</p>}
          {run?.state === "sending" && <p className="muted">Waiting for the server…</p>}
          {run?.state === "failed" && <p role="alert">{run.message}</p>}
          {run?.state === "done" && run.result.outcome === "error" && <p role="alert">{run.result.message}</p>}
        </>
      )}
    </section>
  );
}

function Received({ response }: { response: RunResponse }) {
  const [pane, setPane] = useState<"body" | "headers">("body");
  const [raw, setRaw] = useState(false);
  const { status, statusText, headers, body, redirects } = response;
  const isGrpc = response.protocol === "grpc";
  const pretty = useMemo(() => (body.encoding === "utf8" ? formatJson(body.data) : null), [body]);

  return (
    <>
      <div className="response-bar">
        <h2>Response</h2>
        <span className="status" data-class={describeStatus(isGrpc, status).color}>
          {`${status} ${statusText}`.trim()}
        </span>
        <span>{response.timeMs} ms</span>
        <span>{formatBytes(response.sizeBytes)}</span>
        {redirects > 0 && (
          <span className="muted">
            {redirects === 1 ? "1 redirect" : `${redirects} redirects`} to {response.url}
          </span>
        )}
      </div>
      {response.message && <p className="response-message">{response.message}</p>}
      <div className="panes">
        <button aria-pressed={pane === "body"} onClick={() => setPane("body")}>
          Response body
        </button>
        <button aria-pressed={pane === "headers"} onClick={() => setPane("headers")}>
          {isGrpc ? "Response metadata" : "Response headers"}
          <span className="count">{headers.length}</span>
        </button>
        {pane === "body" && pretty !== null && (
          <>
            <button className="push" aria-pressed={!raw} onClick={() => setRaw(false)}>
              Pretty
            </button>
            <button aria-pressed={raw} onClick={() => setRaw(true)}>
              Raw
            </button>
          </>
        )}
      </div>
      {pane === "body" ? <Body response={response} text={raw || pretty === null ? body.data : pretty} /> : <Headers headers={headers} />}
    </>
  );
}

function Body({ response, text }: { response: RunResponse; text: string }) {
  if (response.body.encoding === "base64") return <p className="muted">This response is not text, so it can’t be shown here.</p>;
  if (!text) return <p className="muted">{response.protocol === "grpc" ? "The response has no message." : "The response has no body."}</p>;
  return (
    <>
      {(response.truncated || text.length > MAX_SHOWN) && <p className="muted">This response is long. Only the start is shown.</p>}
      <pre aria-label="Response body" tabIndex={0}>
        {text.slice(0, MAX_SHOWN)}
      </pre>
    </>
  );
}

function Headers({ headers }: { headers: RunResponse["headers"] }) {
  return (
    <table className="response-headers">
      <tbody>
        {headers.map((h, i) => (
          <tr key={i}>
            <th scope="row">{h.key}</th>
            <td>{h.value}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
