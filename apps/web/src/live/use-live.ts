import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type Dispatch } from "react";
import { collectionsKey } from "../collections/use-collections";
import { api, type Collection, type LiveMessage, type LivePerson } from "../lib/api";
import type { TabsState } from "../requests/tabs";
import { connectLive } from "./connection";
import { liveTab, unsent, type LiveAction, type LiveField } from "./reducer";

const SEND_EVERY_MS = 250;
const SHOW_CHANGE_MS = 3000;

export type LiveRequest = {
  /** Who else has it open. */
  others: LivePerson[];
  lastChange?: { name: string; fields: LiveField[] };
};

/** Shares edits of saved requests with everyone who has them open. Returns who and what, by request. */
export function useLive(token: string, userId: number, tabs: TabsState, dispatch: Dispatch<LiveAction>) {
  const [requests, setRequests] = useState<Record<number, LiveRequest | undefined>>({});
  const queryClient = useQueryClient();
  const connection = useRef<ReturnType<typeof connectLive>>(undefined);
  const joined = useRef(new Set<number>());
  const sending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(tabs);
  latest.current = tabs;

  const wanted = [...new Set(tabs.tabs.filter((t) => t.saved && !t.alone).map((t) => t.saved!.requestId))].sort((a, b) => a - b).join();

  function sync() {
    if (!connection.current?.isReady()) return;
    const ids = new Set(latest.current.tabs.filter((t) => t.saved && !t.alone).map((t) => t.saved!.requestId));
    for (const requestId of [...joined.current].filter((id) => !ids.has(id))) {
      connection.current.send({ type: "close", requestId });
      joined.current.delete(requestId);
      setRequests((all) => ({ ...all, [requestId]: undefined }));
    }
    for (const requestId of [...ids].filter((id) => !joined.current.has(id))) {
      connection.current.send({ type: "open", requestId });
      joined.current.add(requestId);
    }
  }

  async function catchUp(requestId: number, version: number) {
    const tab = liveTab(latest.current.tabs, requestId);
    if (!tab || tab.saved!.version >= version) return;
    // When this fails, saving still works: it only adds a version.
    const request = await api.request(token, requestId).catch(() => null);
    if (request) dispatch({ type: "liveCaughtUp", requestId, content: request.content, version: request.version.number });
  }

  function receive(message: LiveMessage) {
    if (message.type === "changed") {
      const known = queryClient.getQueryData<Collection[]>(collectionsKey)?.some((c) => c.id === message.collectionId);
      if (known) void queryClient.invalidateQueries({ queryKey: collectionsKey });
      return;
    }
    const { requestId } = message;
    if (message.type === "saved") {
      void queryClient.invalidateQueries({ queryKey: ["versions", requestId] });
      void catchUp(requestId, message.version);
      return;
    }
    // Left in the meantime.
    if (!joined.current.has(requestId)) return;
    const update = (patch: Partial<LiveRequest>) => setRequests((all) => ({ ...all, [requestId]: { others: [], ...all[requestId], ...patch } }));
    const notMe = (people: LivePerson[]) => people.filter((p) => p.userId !== userId);

    switch (message.type) {
      case "opened":
        dispatch({ type: "liveOpened", requestId, fields: message.fields });
        update({ others: notMe(message.people) });
        void catchUp(requestId, message.version);
        break;
      case "people":
        update({ others: notMe(message.people) });
        break;
      case "edit": {
        const { fields, mine, by } = message;
        dispatch({ type: "liveEdit", requestId, fields, mine });
        if (mine || by.userId === userId) return;
        const lastChange = { name: by.name, fields: Object.keys(fields) as LiveField[] };
        update({ lastChange });
        setTimeout(() => setRequests((all) => (all[requestId]?.lastChange === lastChange ? { ...all, [requestId]: { ...all[requestId]!, lastChange: undefined } } : all)), SHOW_CHANGE_MS);
        break;
      }
      case "denied":
        joined.current.delete(requestId);
        dispatch({ type: "liveDenied", requestId });
        setRequests((all) => ({ ...all, [requestId]: undefined }));
        break;
    }
  }

  // The connection lives longer than one render, and needs the newest of these.
  const handlers = useRef({ sync, receive });
  handlers.current = { sync, receive };

  useEffect(() => {
    const live = connectLive(token, {
      onReady: () => handlers.current.sync(),
      onMessage: (message) => handlers.current.receive(message),
      onLost: () => {
        joined.current.clear();
        setRequests({});
        dispatch({ type: "liveLost" });
      },
    });
    connection.current = live;
    const ids = joined.current;
    return () => {
      clearTimeout(sending.current);
      sending.current = undefined;
      ids.clear();
      live.close();
    };
  }, [token, dispatch]);

  useEffect(() => handlers.current.sync(), [wanted]);

  function flush() {
    sending.current = undefined;
    if (!connection.current?.isReady()) return;
    for (const tab of latest.current.tabs) {
      const fields = unsent(tab);
      if (Object.keys(fields).length === 0 || !joined.current.has(tab.saved!.requestId)) continue;
      const edit = { requestId: tab.saved!.requestId, fields };
      connection.current.send({ type: "edit", ...edit });
      dispatch({ type: "liveSent", ...edit });
    }
  }
  useEffect(() => {
    if (tabs.tabs.some((t) => Object.keys(unsent(t)).length > 0)) sending.current ??= setTimeout(flush, SEND_EVERY_MS);
  }, [tabs]);

  return requests;
}
