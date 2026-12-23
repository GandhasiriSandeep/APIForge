import { useReducer, useState } from "react";
import { CloseIcon, PlusIcon } from "../layout/icons";
import { ParamTable } from "./ParamTable";
import { METHODS, initialTabs, tabsReducer, type Method, type RequestDraft } from "./tabs";

const PANES = ["Params", "Headers", "Body"] as const;

export function RequestEditor() {
  const [{ tabs, activeId }, dispatch] = useReducer(tabsReducer, undefined, initialTabs);
  const [pane, setPane] = useState<(typeof PANES)[number]>("Params");
  const request = tabs.find((t) => t.id === activeId)!;
  const edit = (patch: Partial<RequestDraft>) => dispatch({ type: "edit", patch });
  const counts = { Params: request.params.length, Headers: request.headers.length, Body: 0 };

  return (
    <main className="editor">
      <div className="request-tabs">
        {tabs.map((tab) => {
          const title = tab.url || "Untitled request";
          return (
            <div key={tab.id} className="request-tab" data-active={tab.id === activeId}>
              <button aria-current={tab.id === activeId} title={title} onClick={() => dispatch({ type: "select", id: tab.id })}>
                <span className="method" data-method={tab.method}>
                  {tab.method}
                </span>
                <span className="request-tab-title">{title}</span>
              </button>
              <button className="icon-button" aria-label={`Close ${title}`} onClick={() => dispatch({ type: "close", id: tab.id })}>
                <CloseIcon />
              </button>
            </div>
          );
        })}
        <button className="icon-button" aria-label="New request" onClick={() => dispatch({ type: "open" })}>
          <PlusIcon />
        </button>
      </div>

      <div className="urlbar">
        <select className="method" data-method={request.method} aria-label="Method" value={request.method} onChange={(e) => edit({ method: e.target.value as Method })}>
          {METHODS.map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <input aria-label="Request URL" placeholder="Enter a URL" spellCheck={false} value={request.url} onChange={(e) => edit({ url: e.target.value })} />
        <button className="button primary" disabled title="Sending requests is not available yet">
          Send
        </button>
      </div>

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
        {pane === "Body" && (
          <textarea aria-label="Request body" placeholder="Request body" spellCheck={false} value={request.body} onChange={(e) => edit({ body: e.target.value })} />
        )}
      </section>

      <section className="response" aria-label="Response">
        <h2>Response</h2>
        <p className="muted">Responses will appear here once sending is available.</p>
      </section>
    </main>
  );
}
