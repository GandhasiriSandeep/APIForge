import { baselineOf, fromContent, hasTypedCredential, toBodyContent } from "../collections/content";
import type { LiveFields, RequestContent } from "../lib/api";
import { toAuth } from "../requests/run-request";
import { tabsReducer, type BodyDraft, type RequestDraft, type Tab, type TabsAction, type TabsState } from "../requests/tabs";

export type LiveField = keyof LiveFields;
type Texts = Partial<Record<LiveField, string>>;
export type LiveState = {
  /** What everyone has, as JSON. A part of the draft that differs was edited here and not sent yet. */
  shared: Texts;
  /** How many edits were sent and did not come back yet. The server puts them after what arrives until then. */
  inFlight: Partial<Record<LiveField, number>>;
};

export type LiveAction =
  /** The state of the request when joining, or joining again. Only edited parts are in `fields`. */
  | { type: "liveOpened"; requestId: number; fields: Partial<LiveFields> }
  | { type: "liveEdit"; requestId: number; fields: Partial<LiveFields>; mine: boolean }
  | { type: "liveSent"; requestId: number; fields: Partial<LiveFields> }
  | { type: "liveLost" }
  | { type: "liveDenied"; requestId: number }
  /** A version that someone else saved. */
  | { type: "liveCaughtUp"; requestId: number; content: RequestContent; version: number }
  | { type: "setAlone"; id: number; alone: boolean };

const FIELDS: LiveField[] = ["method", "url", "headers", "auth", "body", "grpc"];
const MAX_LENGTH = 1_500_000;
const SENSITIVE_HEADER = /auth|cookie|token|secret|password|api[-_]?key/i;

/** The tab in which a request is edited together. There is at most one. */
export const liveTab = (tabs: Tab[], requestId: number) => tabs.find((t) => t.saved?.requestId === requestId && !t.alone);

export function reduceTabs(state: TabsState, action: TabsAction | LiveAction): TabsState {
  switch (action.type) {
    case "liveOpened":
      return change(state, action.requestId, (tab) => join(tab, action.fields));
    case "liveEdit":
      return change(state, action.requestId, (tab) => (action.mine ? arrived(tab, action.fields) : take(tab, action.fields)));
    case "liveSent":
      return change(state, action.requestId, (tab) => sent(tab, action.fields));
    case "liveLost":
      return { ...state, tabs: state.tabs.map(lose) };
    case "liveDenied":
      return change(state, action.requestId, (tab) => ({ ...tab, alone: true, live: null }));
    case "liveCaughtUp":
      return change(state, action.requestId, (tab) => catchUp(tab, action.content, action.version));
    case "setAlone": {
      const requestId = state.tabs.find((t) => t.id === action.id)?.saved?.requestId;
      return {
        ...state,
        tabs: state.tabs.map((t) => {
          if (t.id === action.id) return { ...t, alone: action.alone, live: null };
          return !action.alone && t.saved?.requestId === requestId ? { ...t, alone: true, live: null } : t;
        }),
      };
    }
    case "markSaved": {
      const next = tabsReducer(state, action);
      return { ...next, tabs: next.tabs.map((t) => (t.id === action.id ? shareSaved(t) : t)) };
    }
    default:
      return tabsReducer(state, action);
  }
}

function change(state: TabsState, requestId: number, update: (tab: Tab) => Tab): TabsState {
  const found = liveTab(state.tabs, requestId);
  return found ? { ...state, tabs: state.tabs.map((t) => (t === found ? update(t) : t)) } : state;
}

/** The edits that the others do not have yet and may see. */
export function unsent(tab: Tab): Partial<LiveFields> {
  if (!tab.live || !tab.saved?.canEdit) return {};
  const fields = fieldsOf(tab);
  return pick(fields, (f) => isDirty(tab, f) && !isPrivate(tab, f) && JSON.stringify(fields[f]).length <= MAX_LENGTH);
}

/** Whether credentials were typed that the others only get once they are saved. */
export const hidesCredentials = (tab: Tab) => tab.live !== null && (["auth", "headers"] as const).some((f) => isDirty(tab, f) && isPrivate(tab, f));

function join(tab: Tab, fields: Partial<LiveFields>): Tab {
  const base = texts(baseOf(tab));
  // Joining again, unsent typing is newer than what the others have. The first time, theirs goes first.
  const before = tab.live ?? (tab.saved!.canEdit ? null : { shared: base, inFlight: {} });
  const theirs = pick(fields, (f) => !before || !isDirty({ ...tab, live: before }, f));
  const next = apply(tab, theirs);
  return { ...next, live: { shared: { ...base, ...texts(fields), ...texts(pick(fieldsOf(next), (f) => f in theirs)) }, inFlight: {} } };
}

function take(tab: Tab, fields: Partial<LiveFields>): Tab {
  if (!tab.live) return tab;
  const { shared, inFlight } = tab.live;
  const theirs = pick(fields, (f) => !isDirty(tab, f) && !inFlight[f]);
  const next = apply(tab, theirs);
  return { ...next, live: { inFlight, shared: { ...shared, ...texts(pick(fieldsOf(next), (f) => f in theirs)) } } };
}

function sent(tab: Tab, fields: Partial<LiveFields>): Tab {
  return count({ ...tab, live: tab.live && { ...tab.live, shared: { ...tab.live.shared, ...texts(fields) } } }, fields, 1);
}
const arrived = (tab: Tab, fields: Partial<LiveFields>) => count(tab, fields, -1);

function count(tab: Tab, fields: Partial<LiveFields>, by: 1 | -1): Tab {
  if (!tab.live) return tab;
  const inFlight = { ...tab.live.inFlight };
  for (const f of FIELDS) if (f in fields) inFlight[f] = Math.max(0, (inFlight[f] ?? 0) + by);
  return { ...tab, live: { ...tab.live, inFlight } };
}

function lose(tab: Tab): Tab {
  if (!tab.live) return tab;
  const { shared, inFlight } = tab.live;
  // Nobody knows whether these arrived, so they count as not sent.
  return { ...tab, live: { shared: pick(shared, (f) => !inFlight[f]), inFlight: {} } };
}

/** Whatever was just saved reaches the others with the new version, credentials included. */
function shareSaved(tab: Tab): Tab {
  if (!tab.live) return tab;
  const base = texts(baseOf(tab));
  const now = texts(fieldsOf(tab));
  const isKnown = (f: LiveField) => isPrivate(tab, f) && now[f] === base[f];
  return { ...tab, live: { ...tab.live, shared: { ...tab.live.shared, ...pick(now, isKnown) } } };
}

/** Parts that are as they were in the old version become as in the new one. The others are unsaved edits, and stay. */
function catchUp(tab: Tab, content: RequestContent, version: number): Tab {
  if (version <= tab.saved!.version) return tab;
  const old = texts(baseOf(tab));
  const now = texts(fieldsOf(tab));
  const draft = fromContent(content);
  const taken = pick(fieldsOf(draft), (f) => now[f] === old[f]);
  const next = apply(tab, taken);
  return {
    ...next,
    saved: { ...tab.saved!, version, baseline: baselineOf(draft) },
    live: tab.live && { ...tab.live, shared: { ...tab.live.shared, ...texts(pick(fieldsOf(next), (f) => f in taken)) } },
  };
}

function fieldsOf(draft: RequestDraft): LiveFields {
  const { method, url, params, headers, auth, body, grpc } = draft;
  return { method, url: { url, params }, headers, auth: toAuth(auth), body: toBodyContent(body), grpc };
}

const baseOf = (tab: Tab) => fieldsOf(fromContent(JSON.parse(tab.saved!.baseline) as RequestContent));

function apply<T extends RequestDraft>(draft: T, { method, url, headers, auth, body, grpc }: Partial<LiveFields>): T {
  return {
    ...draft,
    ...(method && { method }),
    ...url,
    ...(headers && { headers }),
    ...(auth && { auth: { ...draft.auth, ...auth } }),
    ...(body && { body: applyBody(draft.body, body) }),
    ...(grpc && { grpc }),
  };
}

/** Only names of files are shared, so a file that was chosen here stays while its name does. */
function applyBody(current: BodyDraft, body: LiveFields["body"]): BodyDraft {
  if (body.type === "binary") return { ...current, ...body, file: body.fileName === current.fileName ? current.file : undefined };
  if (body.type !== "form-data") return { ...current, ...body };
  const form = body.fields.map((row) => {
    const file = row.isFile ? current.form.find((r) => r.isFile && r.key === row.key && r.value === row.value)?.file : undefined;
    return file ? { ...row, file } : row;
  });
  return { ...current, type: body.type, form };
}

const isDirty = (tab: Tab, field: LiveField) => JSON.stringify(fieldsOf(tab)[field]) !== tab.live?.shared[field];

/** The server has the same rule. */
function isPrivate(draft: RequestDraft, field: LiveField) {
  if (field === "auth") return hasTypedCredential(draft);
  return field === "headers" && draft.headers.some((h) => SENSITIVE_HEADER.test(h.key) && isTyped(h.value.replace(/^\s*(bearer|basic|token)\s/i, "")));
}
const isTyped = (text: string) => text.replace(/\{\{[^{}]+\}\}/g, "").trim() !== "";

function pick<T extends object>(source: T, keep: (field: LiveField) => boolean): Partial<T> {
  return Object.fromEntries(Object.entries(source).filter(([f]) => keep(f as LiveField))) as Partial<T>;
}

const texts = (fields: Partial<LiveFields>): Texts => Object.fromEntries(Object.entries(fields).map(([f, value]) => [f, JSON.stringify(value)]));
