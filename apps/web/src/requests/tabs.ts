import { applyParams, readParams, type Param } from "./query";

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;
export type Method = (typeof METHODS)[number];

export type RequestDraft = {
  method: Method;
  url: string;
  params: Param[];
  headers: Param[];
  body: string;
};
export type Tab = RequestDraft & { id: number };
export type TabsState = { tabs: Tab[]; activeId: number };

export type TabsAction =
  | { type: "open" }
  | { type: "select"; id: number }
  | { type: "close"; id: number }
  | { type: "edit"; patch: Partial<RequestDraft> };

function blankTab(id: number): Tab {
  return { id, method: "GET", url: "", params: [], headers: [], body: "" };
}

export function initialTabs(): TabsState {
  return { tabs: [blankTab(1)], activeId: 1 };
}

export function tabsReducer(state: TabsState, action: TabsAction): TabsState {
  // Higher than every open tab, so an id is never shared.
  const nextId = Math.max(...state.tabs.map((t) => t.id)) + 1;

  switch (action.type) {
    case "open":
      return { tabs: [...state.tabs, blankTab(nextId)], activeId: nextId };
    case "select":
      return { ...state, activeId: action.id };
    case "close": {
      const index = state.tabs.findIndex((t) => t.id === action.id);
      const tabs = state.tabs.filter((t) => t.id !== action.id);
      if (tabs.length === 0) return { tabs: [blankTab(nextId)], activeId: nextId };
      if (action.id !== state.activeId) return { ...state, tabs };
      const neighbour = tabs[Math.min(index, tabs.length - 1)]!;
      return { tabs, activeId: neighbour.id };
    }
    case "edit":
      return {
        ...state,
        tabs: state.tabs.map((tab) => (tab.id === state.activeId ? edit(tab, action.patch) : tab)),
      };
  }
}

function edit(tab: Tab, patch: Partial<RequestDraft>): Tab {
  const next = { ...tab, ...patch };
  if (patch.url !== undefined) next.params = readParams(patch.url, tab.params);
  else if (patch.params) next.url = applyParams(tab.url, patch.params);
  return next;
}
