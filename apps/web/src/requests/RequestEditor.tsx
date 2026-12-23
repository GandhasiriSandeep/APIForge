import { useState, type Dispatch } from "react";
import { baselineOf } from "../collections/content";
import { SaveForm } from "../collections/SaveForm";
import { CloseIcon, PlusIcon } from "../layout/icons";
import { VariablesUsed } from "../environments/VariablesUsed";
import type { ActiveEnvironments, Environment } from "../lib/api";
import { ResponseView } from "../response/ResponseView";
import { AuthPane } from "./AuthPane";
import { BodyPane } from "./BodyPane";
import { isCurl, parseCurl } from "./curl";
import { ParamTable } from "./ParamTable";
import { toRunRequest } from "./run-request";
import { METHODS, savedAs, type Method, type RequestDraft, type TabsAction, type TabsState } from "./tabs";
import { useRuns } from "./use-runs";

const PANES = ["Params", "Auth", "Headers", "Body"] as const;

type Props = {
  token: string;
  tabs: TabsState;
  dispatch: Dispatch<TabsAction>;
  /** Hidden rather than removed while something else is open, so that nothing typed is lost. */
  hidden: boolean;
  environments: Environment[];
  active: ActiveEnvironments;
  onShowVersions: (requestId: number) => void;
};

export function RequestEditor({ token, tabs: { tabs, activeId, nextId }, dispatch, hidden, environments, active, onShowVersions }: Props) {
  const [savingId, setSavingId] = useState<number | null>(null);
  const [pane, setPane] = useState<(typeof PANES)[number]>("Params");
  const [pasted, setPasted] = useState<{ tabId: number; error?: string; warnings?: string[] } | null>(null);
  const request = tabs.find((t) => t.id === activeId)!;
  const edit = (patch: Partial<RequestDraft>) => dispatch({ type: "edit", patch });
  const { runs, send, clear } = useRuns(token);
  const run = runs[activeId];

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
  const counts = { Params: request.params.length, Headers: request.headers.length, Auth: 0, Body: 0 };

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
        </select>
        <input
          aria-label="Request URL"
          placeholder="Enter a URL or paste a cURL command"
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
      </div>
      <VariablesUsed draft={request} environments={environments} active={active} />

      <section className="request-details" aria-label="Request">
        <div className="panes">
          {PANES.map((name) => (
            <button key={name} aria-pressed={pane === name} onClick={() => setPane(name)}>
              {name}
              {counts[name] > 0 && <span className="count">{counts[name]}</span>}
            </button>
          ))}
        </div>
        {pane === "Params" && <ParamTable key={activeId} noun="Parameter" rows={request.params} onChange={(params) => edit({ params })} />}
        {pane === "Headers" && <ParamTable key={activeId} noun="Header" rows={request.headers} onChange={(headers) => edit({ headers })} />}
        {pane === "Auth" && <AuthPane auth={request.auth} onChange={(auth) => edit({ auth })} />}
        {pane === "Body" && <BodyPane key={activeId} body={request.body} onChange={(body) => edit({ body })} />}
      </section>

      <ResponseView key={activeId} run={run} />
    </main>
  );
}
