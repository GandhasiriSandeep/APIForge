import { baselineOf, fromContent } from "../collections/content";
import type { LiveFields, RequestContent } from "../lib/api";
import { initialTabs, type RequestDraft, type TabsState } from "../requests/tabs";
import { hidesCredentials, reduceTabs, unsent } from "./reducer";

const content: RequestContent = { method: "GET", url: "/a", params: [], headers: [], auth: { type: "none" }, body: { type: "none" } };
const url = (text: string) => ({ url: text, params: [] });
const savedAs = (canEdit = true, version = 1) => ({ requestId: 5, collectionId: 1, name: "R", version, canEdit, baseline: baselineOf(fromContent(content)) });

/** A small room: applies actions to one person's tabs. */
function person(canEdit = true) {
  let state: TabsState = reduceTabs(initialTabs(), { type: "openSaved", saved: savedAs(canEdit), draft: fromContent(content) });
  const act = (action: Parameters<typeof reduceTabs>[1]) => (state = reduceTabs(state, action));
  return {
    act,
    tab: () => state.tabs.find((t) => t.id === state.activeId)!,
    edit: (patch: Partial<RequestDraft>) => act({ type: "edit", patch }),
    opened: (fields: Partial<LiveFields> = {}) => act({ type: "liveOpened", requestId: 5, fields }),
    remote: (fields: Partial<LiveFields>, mine = false) => act({ type: "liveEdit", requestId: 5, fields, mine }),
    /** What the hook does: takes what is unsent and marks it as sent. */
    send() {
      const fields = unsent(state.tabs.find((t) => t.id === state.activeId)!);
      act({ type: "liveSent", requestId: 5, fields });
      return fields;
    },
    lost: () => act({ type: "liveLost" }),
    saved: (next: RequestContent, version: number) => act({ type: "liveCaughtUp", requestId: 5, content: next, version }),
    changed: () => baselineOf(state.tabs.find((t) => t.id === state.activeId)!) !== state.tabs.find((t) => t.id === state.activeId)!.saved!.baseline,
  };
}

test("only what was edited is sent, and it is sent once", () => {
  const p = person();
  expect(unsent(p.tab())).toEqual({});
  p.opened();
  p.edit({ url: "/b?x=1" });
  expect(p.send()).toEqual({ url: { url: "/b?x=1", params: [{ key: "x", value: "1", enabled: true }] } });
  expect(p.send()).toEqual({});
});

test("an edit by someone else shows up and is not sent back", () => {
  const p = person();
  p.opened({ method: "PUT" });
  p.remote({ url: url("/b"), auth: { type: "bearer", token: "{{t}}" }, body: { type: "json", content: "{}" } });
  expect(p.tab()).toMatchObject({ method: "PUT", url: "/b", auth: { type: "bearer", token: "{{t}}" }, body: { type: "json", content: "{}" } });
  expect(p.send()).toEqual({});
});

test("people who edit the same part at once end up with the last write", () => {
  const [a, b] = [person(), person()];
  a.opened();
  b.opened();
  a.edit({ url: "/a1" });
  b.edit({ url: "/b1" });
  const [fromA, fromB] = [a.send(), b.send()];
  // The server put A first and B second.
  a.remote(fromA, true);
  b.remote(fromA);
  a.remote(fromB);
  b.remote(fromB, true);
  expect([a.tab().url, b.tab().url]).toEqual(["/b1", "/b1"]);

  // Typing that is not sent yet comes later, so it wins.
  a.edit({ url: "/a2" });
  a.remote({ url: url("/b2") });
  expect(a.tab().url).toBe("/a2");
  expect(a.send()).toEqual({ url: url("/a2") });
});

test("after a lost connection, what may not have arrived is sent again", () => {
  const p = person();
  p.opened();
  p.edit({ method: "PUT" });
  p.send();
  p.lost();
  p.edit({ url: "/typed-offline" });
  p.opened({ method: "PATCH", url: url("/old"), headers: [{ key: "a", value: "b", enabled: true }] });
  expect(p.tab()).toMatchObject({ method: "PUT", url: "/typed-offline", headers: [{ key: "a" }] });
  expect(p.send()).toEqual({ method: "PUT", url: url("/typed-offline") });
  p.remote({ method: "PUT", url: url("/typed-offline") }, true);

  // The room was empty meanwhile and forgot everything.
  p.lost();
  p.opened();
  expect(Object.keys(p.send()).sort()).toEqual(["headers", "method", "url"]);
});

test("typed credentials stay here, variables are sent", () => {
  const p = person();
  p.opened();
  p.edit({ auth: { ...p.tab().auth, type: "bearer", token: "s3cret" }, headers: [{ key: "X-Api-Key", value: "s3cret", enabled: true }] });
  expect(p.send()).toEqual({});
  p.edit({ auth: { ...p.tab().auth, token: "{{t}}" }, headers: [{ key: "X-Api-Key", value: "{{k}}", enabled: true }] });
  expect(p.send()).toEqual({ auth: { type: "bearer", token: "{{t}}" }, headers: [{ key: "X-Api-Key", value: "{{k}}", enabled: true }] });
});

test("someone who may only look keeps their own changes and sends nothing", () => {
  const p = person(false);
  p.opened();
  p.edit({ url: "/mine" });
  expect(p.send()).toEqual({});
  p.remote({ url: url("/theirs"), method: "PUT" });
  expect(p.tab()).toMatchObject({ url: "/mine", method: "PUT" });
});

test("a version saved by someone else is taken over, without losing unsaved edits", () => {
  const p = person();
  p.opened({ url: url("/new") });
  p.edit({ method: "PUT" });
  p.saved({ ...content, url: "/new", headers: [{ key: "h", value: "1", enabled: true }] }, 2);
  expect(p.tab()).toMatchObject({ method: "PUT", url: "/new", headers: [{ key: "h" }], saved: { version: 2 } });
  expect(p.send()).toEqual({ method: "PUT" });
  p.edit({ method: "GET" });
  expect(p.changed()).toBe(false);
  // An answer that arrives late must not go back.
  p.saved(content, 1);
  expect(p.tab().saved!.version).toBe(2);
});

test("a chosen file stays when only other parts of the form change", () => {
  const p = person();
  p.opened();
  const file = new File(["x"], "a.png");
  p.edit({ body: { ...p.tab().body, type: "form-data", form: [{ key: "f", value: "a.png", enabled: true, isFile: true, file }] } });
  p.remote(p.send(), true);
  p.remote({ body: { type: "form-data", fields: [{ key: "f", value: "a.png", enabled: true, isFile: true }, { key: "n", value: "1", enabled: true, isFile: false }] } });
  expect(p.tab().body.form.map((r) => r.file)).toEqual([file, undefined]);
  p.remote({ body: { type: "form-data", fields: [{ key: "f", value: "b.png", enabled: true, isFile: true }] } });
  expect(p.tab().body.form[0]!.file).toBeUndefined();
});

test("editing alone is a choice, and an earlier version starts that way", () => {
  const p = person();
  p.opened();
  p.act({ type: "setAlone", id: p.tab().id, alone: true });
  p.remote({ method: "PUT" });
  expect(p.tab()).toMatchObject({ method: "GET", live: null });
  const first = p.tab().id;

  p.act({ type: "openVersion", saved: savedAs(), draft: { ...fromContent(content), url: "/old" } });
  expect(p.tab().alone).toBe(true);
  p.act({ type: "select", id: first });
  p.act({ type: "setAlone", id: first, alone: false });
  expect(p.tab().alone).toBe(false);
});

test("credentials count as shared once they are saved", () => {
  const p = person();
  p.opened();
  p.edit({ auth: { ...p.tab().auth, type: "bearer", token: "s3cret" } });
  expect(hidesCredentials(p.tab())).toBe(true);
  p.act({ type: "markSaved", id: p.tab().id, saved: { ...p.tab().saved!, version: 2, baseline: baselineOf(p.tab()) } });
  expect(hidesCredentials(p.tab())).toBe(false);
});
