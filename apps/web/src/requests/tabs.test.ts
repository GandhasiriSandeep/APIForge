import { initialTabs, tabsReducer, type TabsState } from "./tabs";

const ids = (s: TabsState) => s.tabs.map((t) => t.id);
const open = (n: number) => {
  let s = initialTabs();
  for (let i = 1; i < n; i++) s = tabsReducer(s, { type: "open" });
  return s;
};

test("a new tab opens at the end and becomes active", () => {
  const s = open(2);
  expect(s.tabs).toHaveLength(2);
  expect(s.activeId).toBe(ids(s)[1]);
});

test("closing the active tab activates its right neighbour, or the left one at the end", () => {
  let s = open(3);
  const [a, b, c] = ids(s) as [number, number, number];
  s = tabsReducer(s, { type: "select", id: b });
  s = tabsReducer(s, { type: "close", id: b });
  expect(s.activeId).toBe(c);
  s = tabsReducer(s, { type: "close", id: c });
  expect(s.activeId).toBe(a);
});

test("closing a background tab leaves the active one alone", () => {
  let s = open(2);
  const [a, b] = ids(s) as [number, number];
  s = tabsReducer(s, { type: "close", id: a });
  expect(s).toMatchObject({ activeId: b });
});

test("closing the last tab leaves a fresh one", () => {
  const s = initialTabs();
  const next = tabsReducer(s, { type: "close", id: s.activeId });
  expect(next.tabs).toHaveLength(1);
  expect(next.activeId).not.toBe(s.activeId);
});

test("the URL and the params table stay in step", () => {
  let s = initialTabs();
  s = tabsReducer(s, { type: "edit", patch: { url: "/orders?page=1" } });
  expect(s.tabs[0]!.params).toEqual([{ key: "page", value: "1", enabled: true }]);
  s = tabsReducer(s, { type: "edit", patch: { params: [{ key: "page", value: "2", enabled: true }] } });
  expect(s.tabs[0]!.url).toBe("/orders?page=2");
});

test("a closed tab's id is never used again", () => {
  let s = open(2);
  const closed = s.activeId;
  s = tabsReducer(s, { type: "close", id: closed });
  s = tabsReducer(s, { type: "open" });
  expect(s.activeId).not.toBe(closed);
});

const savedRequest = (requestId: number) => ({
  type: "openSaved" as const,
  saved: { requestId, collectionId: 1, name: "Get order", version: 1, canEdit: true, baseline: "" },
  draft: { ...draftOf(initialTabs()), url: "/orders" },
});
const draftOf = (s: TabsState) => {
  const { id, saved, ...draft } = s.tabs[0]!;
  return draft;
};

test("opening a saved request reuses an untouched tab, otherwise adds one", () => {
  let s = tabsReducer(initialTabs(), savedRequest(5));
  expect(s.tabs).toHaveLength(1);
  expect(s.tabs[0]).toMatchObject({ url: "/orders", saved: { requestId: 5 } });
  s = tabsReducer(s, savedRequest(6));
  expect(s.tabs).toHaveLength(2);
  expect(s.activeId).toBe(s.tabs[1]!.id);
});

test("a saved request that is already open is shown, with its unsaved edits", () => {
  let s = tabsReducer(initialTabs(), savedRequest(5));
  s = tabsReducer(s, { type: "edit", patch: { url: "/edited" } });
  s = tabsReducer(s, { type: "open" });
  s = tabsReducer(s, savedRequest(5));
  expect(s.tabs).toHaveLength(2);
  expect(s.tabs.find((t) => t.id === s.activeId)!.url).toBe("/edited");
});

test("an earlier version opens in its own tab and leaves unsaved edits alone", () => {
  let s = tabsReducer(initialTabs(), savedRequest(5));
  s = tabsReducer(s, { type: "edit", patch: { url: "/edited" } });
  s = tabsReducer(s, { ...savedRequest(5), type: "openVersion" });
  expect(s.tabs.map((t) => t.url)).toEqual(["/edited", "/orders"]);
  expect(s.activeId).toBe(s.tabs[1]!.id);
});
