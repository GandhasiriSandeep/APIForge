import type { LiveState } from "../live/reducer";
import type { GrpcTarget, SavedRequest } from "../lib/api";
import { applyParams, readParams, type Param } from "./query";

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
/** GRPC marks a request that calls the gRPC method in its `grpc` part. */
export type Method = (typeof METHODS)[number] | "GRPC";

export type BodyType = "none" | "json" | "raw" | "urlencoded" | "form-data" | "binary";
export type AuthType = "none" | "bearer" | "basic" | "apikey";

// Body and auth keep what was typed for every type, so switching back and forth
// loses nothing. Only the chosen type is sent.
export type BodyDraft = { type: BodyType; content: string; fields: Param[]; form: FormRow[]; fileName: string; file?: File };
/** For a file, `value` is its name. `file` is missing until it is chosen in this tab, because only names are saved. */
export type FormRow = Param & { isFile: boolean; file?: File };
export type AuthDraft = {
  type: AuthType;
  token: string;
  username: string;
  password: string;
  key: string;
  value: string;
  in: "header" | "query";
};

export type RequestDraft = {
  method: Method;
  url: string;
  params: Param[];
  headers: Param[];
  auth: AuthDraft;
  body: BodyDraft;
  /** Kept, but not sent, when `method` is not GRPC. */
  grpc: GrpcTarget;
};
/** The saved request that a tab shows. `baseline` is its content when last opened or saved. */
export type SavedAs = { requestId: number; collectionId: number; name: string; version: number; canEdit: boolean; baseline: string };
export type Tab = RequestDraft & {
  id: number;
  saved: SavedAs | null;
  /** Whether to keep edits of a saved request out of live editing. */
  alone: boolean;
  /** null while not connected to the others. */
  live: LiveState | null;
};
export type TabsState = { tabs: Tab[]; activeId: number; nextId: number };

export type TabsAction =
  | { type: "open" }
  | { type: "select"; id: number }
  | { type: "close"; id: number }
  | { type: "openSaved"; saved: SavedAs; draft: RequestDraft }
  /** Like openSaved, but in a tab of its own, next to any open edits of the same request and not shared live. */
  | { type: "openVersion"; saved: SavedAs; draft: RequestDraft }
  /** An unsaved request in a tab of its own. */
  | { type: "openDraft"; draft: RequestDraft }
  | { type: "markSaved"; id: number; saved: SavedAs }
  | { type: "edit"; patch: Partial<RequestDraft> };

export function blankDraft(): RequestDraft {
  return {
    method: "GET",
    url: "",
    params: [],
    headers: [],
    auth: { type: "none", token: "", username: "", password: "", key: "", value: "", in: "header" },
    body: { type: "none", content: "", fields: [], form: [], fileName: "" },
    grpc: { service: "", method: "", protos: [] },
  };
}

/** A gRPC message is always JSON, whatever type was chosen for HTTP. */
export const sentBody = ({ method, body }: RequestDraft): BodyDraft => (method === "GRPC" ? { ...body, type: "json" } : body);

export function savedAs({ id, collectionId, name, canEdit, version }: SavedRequest, baseline: string): SavedAs {
  return { requestId: id, collectionId, name, canEdit, version: version.number, baseline };
}

const blankTab = (id: number): Tab => ({ ...blankDraft(), id, saved: null, alone: false, live: null });

function isUntouched({ id, saved, alone, live, ...draft }: Tab) {
  return !saved && JSON.stringify(draft) === JSON.stringify(blankDraft());
}

export function initialTabs(): TabsState {
  return { tabs: [blankTab(1)], activeId: 1, nextId: 2 };
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  const { nextId } = state;

  switch (action.type) {
    case "open":
      return { tabs: [...state.tabs, blankTab(nextId)], activeId: nextId, nextId: nextId + 1 };
    case "select":
      return { ...state, activeId: action.id };
    case "close": {
      const index = state.tabs.findIndex((t) => t.id === action.id);
      const tabs = state.tabs.filter((t) => t.id !== action.id);
      if (tabs.length === 0) return { tabs: [blankTab(nextId)], activeId: nextId, nextId: nextId + 1 };
      if (action.id !== state.activeId) return { ...state, tabs };
      const neighbour = tabs[Math.min(index, tabs.length - 1)]!;
      return { ...state, tabs, activeId: neighbour.id };
    }
    case "openSaved":
    case "openVersion":
    case "openDraft": {
      const saved = action.type === "openDraft" ? null : action.saved;
      const already = action.type === "openSaved" && state.tabs.find((t) => t.saved?.requestId === action.saved.requestId);
      if (already) return { ...state, activeId: already.id };
      const tab: Tab = { ...action.draft, id: nextId, saved, alone: action.type === "openVersion", live: null };
      const active = state.tabs.find((t) => t.id === state.activeId)!;
      const tabs = isUntouched(active) ? state.tabs.map((t) => (t === active ? tab : t)) : [...state.tabs, tab];
      return { tabs, activeId: nextId, nextId: nextId + 1 };
    }
    case "markSaved":
      return { ...state, tabs: state.tabs.map((t) => (t.id === action.id ? markSaved(t, action.saved) : t)) };
    case "edit":
      return {
        ...state,
        tabs: state.tabs.map((tab) => (tab.id === state.activeId ? edit(tab, action.patch) : tab)),
      };
  }
}

function markSaved(tab: Tab, saved: SavedAs): Tab {
  // Saved as a new request, it has nothing to do with the old one any more.
  return tab.saved?.requestId === saved.requestId ? { ...tab, saved } : { ...tab, saved, alone: false, live: null };
}

function edit(tab: Tab, patch: Partial<RequestDraft>): Tab {
  const next = { ...tab, ...patch };
  if (patch.url !== undefined) next.params = readParams(patch.url, tab.params);
  else if (patch.params) next.url = applyParams(tab.url, patch.params);
  return next;
}
