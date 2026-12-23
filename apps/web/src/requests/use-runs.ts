import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { historyKey } from "../history/use-history";
import { api, type RunRequest, type RunResult } from "../lib/api";

export type Run = { state: "sending" } | { state: "done"; result: RunResult } | { state: "failed"; message: string };

/** The latest run of each request tab. A tab has at most one request in flight. */
export function useRuns(token: string) {
  const [runs, setRuns] = useState<Record<number, Run | undefined>>({});
  const queryClient = useQueryClient();
  const inFlight = useRef(new Map<number, AbortController>());

  useEffect(() => {
    const controllers = inFlight.current;
    return () => controllers.forEach((c) => c.abort());
  }, []);

  const set = (tabId: number, run?: Run) => setRuns((all) => ({ ...all, [tabId]: run }));

  async function send(tabId: number, prepare: () => Promise<RunRequest>) {
    if (inFlight.current.has(tabId)) return;
    const controller = new AbortController();
    inFlight.current.set(tabId, controller);
    set(tabId, { state: "sending" });

    let run: Run;
    try {
      const request = await prepare();
      run = { state: "done", result: await api.run(token, request, controller.signal) };
    } catch (err) {
      const offline = err instanceof TypeError; // What fetch throws when there is no connection.
      run = { state: "failed", message: offline ? "Can’t reach the APIForge server." : (err as Error).message };
    }
    if (controller.signal.aborted) return;
    inFlight.current.delete(tabId);
    set(tabId, run);
    void queryClient.invalidateQueries({ queryKey: historyKey });
  }

  /** Cancels the tab's request, if any, and clears its response. */
  function clear(tabId: number) {
    inFlight.current.get(tabId)?.abort();
    inFlight.current.delete(tabId);
    set(tabId, undefined);
  }

  return { runs, send, clear };
}
