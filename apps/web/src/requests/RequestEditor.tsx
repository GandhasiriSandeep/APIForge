import { useState, type Dispatch } from "react";
import { baselineOf } from "../collections/content";
import { SaveForm } from "../collections/SaveForm";
import { CloseIcon, PlusIcon } from "../layout/icons";
import { VariablesUsed } from "../environments/VariablesUsed";
import { LiveStatus } from "../live/LiveStatus";
import type { LiveAction } from "../live/reducer";
import type { LiveRequest } from "../live/use-live";
import type { ActiveEnvironments, Environment } from "../lib/api";
import { ResponseView } from "../response/ResponseView";
import { AuthPane } from "./AuthPane";
import { BodyPane } from "./BodyPane";
import { CopyCurl } from "./CopyCurl";
import { GrpcPane } from "./GrpcPane";
import { isCurl, parseCurl } from "./curl";
import { ParamTable } from "./ParamTable";
import { toDescribeRequest, toRunRequest } from "./run-request";
import { METHODS, savedAs, type Method, type RequestDraft, type TabsAction, type TabsState } from "./tabs";
import { useGrpcMethods } from "./use-grpc-methods";
import { useRuns } from "./use-runs";

const HTTP_PANES = ["Params", "Auth", "Headers", "Body"] as const;
const GRPC_PANES = ["Message", "Auth", "Metadata"] as const;
type Pane = (typeof HTTP_PANES | typeof GRPC_PANES)[number];

type Props = {
  token: string;
  tabs: TabsState;
  dispatch: Dispatch<TabsAction | LiveAction>;
  live: Record<number, LiveRequest | undefined>;
  /** Hidden rather than removed while something else is open, so that nothing typed is lost. */
  hidden: boolean;
  environments: Environment[];
  active: ActiveEnvironments;
  onShowVersions: (requestId: number) => void;
};

export function RequestEditor({ token, tabs: { tabs, activeId, nextId }, dispatch, live, hidden, environments, active, onShowVersions }: Props) {
  const [savingId, setSavingId] = useState<number | null>(null);
  const [pane, setPane] = useState<Pane>("Params");
  const [pasted, setPasted] = useState<{ tabId: number; error?: string; warnings?: string[] } | null>(null);
  const request = tabs.find((t) => t.id === activeId)!;
  const edit = (patch: Partial<RequestDraft>) => dispatch({ type: "edit", patch });
  const { runs, send, clear } = useRuns(token);
  const run = runs[activeId];
  const methods = useGrpcMethods(token);
  const isGrpc = request.method === "GRPC";
  const panes: readonly Pane[] = isGrpc ? GRPC_PANES : HTTP_PANES;
  const shown = panes.includes(pane) ? pane : panes[0]!;

  function openCurl(command: string) {
    try {
      const { draft, warnings } = parseCurl(command);
      dispatch({ type: "openDraft", draft });
      setPasted({ tabId: nextId, warnings });
    } catch (err) {
      setPasted({ tabId: activeId, error: (err as Error).message });
    }
  }

  const isChanged = request.saved !== null && baselineOf(request) !== request.saved.baseline;
  const counts = { Params: request.params.length, Headers: request.headers.length, Metadata: request.headers.length, Auth: 0, Body: 0, Message: 0 };

  return (
    <main className="editor" hidden={hidden}>
      <div className="request-tabs">
        {tabs.map((tab) => {
          const title = tab.saved?.name || tab.url || "Untitled request";
          return (
            <div key={tab.id} className="request-tab" data-active={tab.id === activeId}>
              <button aria-current={tab.id === activeId} title={title} onClick={() => dispatch({ type: "select", id: tab.id })}>
                <span className="method" data-method={tab.method}>
                  {tab.method}
                </span>{" "}
                <span className="request-tab-title">{title}</span>
              </button>
              <button className="icon-button" aria-label={`Close ${title}`} onClick={() => {
                  clear(tab.id);
                  dispatch({ type: "close", id: tab.id });
                }}
              >
                <CloseIcon />
              </button>
            </div>
          );
        })}
        <button className="icon-button" aria-label="New request" onClick={() => dispatch({ type: "open" })}>
          <PlusIcon />
        </button>
      </div>

      <form
        className="urlbar"
        onSubmit={(e) => {
          e.preventDefault();
          if (request.url.trim()) void send(activeId, () => toRunRequest(request, active));
        }}
      >
        <select className="method" data-method={request.method} aria-label="Method" value={request.method} onChange={(e) => edit({ method: e.target.value as Method })}>
          {METHODS.map((m) => (
            <option key={m}>{m}</option>
          ))}
          <option value="GRPC">gRPC</option>
        </select>
        <input
          aria-label="Request URL"
          placeholder={isGrpc ? "Enter host:port, such as api.example.com:443" : "Enter a URL or paste a cURL command"}
          spellCheck={false}
          value={request.url}
          onChange={(e) => edit({ url: e.target.value })}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (!isCurl(text)) return setPasted(null);
            e.preventDefault();
            openCurl(text);
          }}
        />
        {run?.state === "sending" ? (
          <button key="cancel" type="button" className="button" onClick={() => clear(activeId)}>
            Cancel
          </button>
        ) : (
          <button key="send" className="button primary" disabled={!request.url.trim()}>
            Send
          </button>
        )}
        <button type="button" className="button" aria-expanded={savingId === activeId} onClick={() => setSavingId(activeId)}>
          Save
        </button>
      </form>
      <div className="save-area">
        {pasted?.tabId === activeId && (pasted.error || pasted.warnings?.length) && (
          <div className="paste-note">
            {pasted.error && <p role="alert">{pasted.error}</p>}
            {pasted.warnings?.map((w) => (
              <p key={w} className="warning">
                {w}
              </p>
            ))}
            <button className="link" onClick={() => setPasted(null)}>
              Dismiss
            </button>
          </div>
        )}
        {request.saved && (
          <p className="muted">
            <strong>{request.saved.name}</strong> <span>Version {request.saved.version}</span>
            <button className="link" onClick={() => onShowVersions(request.saved!.requestId)}>
              See all versions
            </button>
            {isChanged && <span className="changed">Unsaved changes</span>}
          </p>
        )}
        {request.saved && (
          <LiveStatus tab={request} request={live[request.saved.requestId]} onAlone={(alone) => dispatch({ type: "setAlone", id: activeId, alone })} />
        )}
        {savingId === activeId && (
          <SaveForm
            key={activeId}
            token={token}
            tab={request}
            onSaved={(saved, baseline) => {
              dispatch({ type: "markSaved", id: activeId, saved: savedAs(saved, baseline) });
              setSavingId(null);
            }}
            onClose={() => setSavingId(null)}
          />
        )}
        {!isGrpc && <CopyCurl draft={request} environments={environments} active={active} />}
      </div>
      <VariablesUsed draft={request} environments={environments} active={active} />

      <section className="request-details" aria-label="Request">
        <div className="panes">
          {panes.map((name) => (
            <button key={name} aria-pressed={shown === name} onClick={() => setPane(name)}>
              {name}
              {counts[name] > 0 && <span className="count">{counts[name]}</span>}
            </button>
          ))}
        </div>
        {shown === "Params" && <ParamTable key={activeId} noun="Parameter" rows={request.params} onChange={(params) => edit({ params })} />}
        {(shown === "Headers" || shown === "Metadata") && <ParamTable key={activeId} noun={isGrpc ? "Metadata" : "Header"} rows={request.headers} onChange={(headers) => edit({ headers })} />}
        {shown === "Auth" && <AuthPane auth={request.auth} isGrpc={isGrpc} onChange={(auth) => edit({ auth })} />}
        {shown === "Body" && <BodyPane key={activeId} body={request.body} onChange={(body) => edit({ body })} />}
        {shown === "Message" && (
          <GrpcPane
            key={activeId}
            grpc={request.grpc}
            message={request.body.content}
            loaded={methods.byTab[activeId]}
            onChange={(grpc, content) => edit({ grpc, body: { ...request.body, content } })}
            onLoad={(protos) => void methods.load(activeId, toDescribeRequest(request, protos, active))}
          />
        )}
      </section>

      <ResponseView key={activeId} run={run} />
    </main>
  );
}
