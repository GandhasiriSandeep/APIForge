import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";

type Reply = { status?: number; body: unknown } | "never";
let calls: { path: string; authorization: string | null; body?: any }[];

function serve(routes: Record<string, Reply>) {
  calls = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ path: input, authorization, ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) });
    const reply = routes[`${init?.method} ${input}`] ?? routes[input] ?? (["environments", "teams", "collections"].some((p) => input === `/api/v1/${p}`) ? { body: [] } : input.endsWith("/publication") ? { body: { isPublic: false, description: null } } : input === "/api/v1/history" ? { body: { entries: [], nextBefore: null } } : undefined);
    if (!reply) throw new Error(`Unexpected request to ${input}`);
    if (reply === "never") {
      return new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason)));
    }
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  });
}

const user = { id: 1, email: "asha@example.com", displayName: "Asha Rao", avatarUrl: null, isPlatformAdmin: false };
const devConfig = { body: { authMode: "dev" } };
const unauthenticated = { status: 401, body: { error: { code: "unauthenticated", message: "Your session is not valid." } } };

/** Stands in for the live connection. Tests play the server. */
class FakeSocket extends EventTarget {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: any[] = [];
  constructor(readonly url: string) {
    super();
    FakeSocket.all.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {}
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  receive(message: object) {
    act(() => void this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) })));
  }
  drop(code = 1006) {
    act(() => void this.dispatchEvent(Object.assign(new Event("close"), { code })));
  }
}

beforeEach(() => {
  FakeSocket.all = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("signing in on a dev server opens the workspace", async () => {
  serve({ "/api/v1/config": devConfig, "/api/v1/dev/token": { body: { token: "t1" } }, "/api/v1/me": { body: user } });
  render(<App />);
  await userEvent.type(await screen.findByLabelText("Work email"), "asha@example.com");
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));

  expect(await screen.findByLabelText("Request URL")).toBeTruthy();
  expect(calls).toContainEqual({ path: "/api/v1/me", authorization: "Bearer t1" });
});

test("SSO sign-in links to the provider and asks to come back here", async () => {
  serve({ "/api/v1/config": { body: { authMode: "sso", ssoLoginUrl: "https://sso.test/login?app=forge" } } });
  render(<App />);
  const link = await screen.findByRole("link", { name: "Continue with SSO" });
  const url = new URL(link.getAttribute("href")!);
  expect(url.searchParams.get("app")).toBe("forge");
  expect(url.searchParams.get("redirect_uri")).toBe(`${window.location.origin}/`);
});

test("a token returned by SSO is used and removed from the address bar", async () => {
  window.history.replaceState(null, "", "/#token=t2");
  serve({ "/api/v1/me": { body: user } });
  render(<App />);
  expect(await screen.findByLabelText("Request URL")).toBeTruthy();
  expect(calls[0]!.authorization).toBe("Bearer t2");
  expect(window.location.href).not.toContain("t2");
});

test("an expired session goes back to sign-in", async () => {
  sessionStorage.setItem("apiforge.token", "old");
  serve({ "/api/v1/me": unauthenticated, "/api/v1/config": devConfig });
  render(<App />);
  expect(await screen.findByLabelText("Work email")).toBeTruthy();
  expect(sessionStorage.getItem("apiforge.token")).toBeNull();
});

test("a server failure is shown without signing the person out", async () => {
  sessionStorage.setItem("apiforge.token", "t");
  serve({ "/api/v1/me": { status: 409, body: { error: { code: "email_in_use", message: "This email already belongs to another account." } } } });
  render(<App />);
  expect(await screen.findByText("This email already belongs to another account.")).toBeTruthy();
  expect(sessionStorage.getItem("apiforge.token")).toBe("t");
});

test("signing out returns to sign-in", async () => {
  sessionStorage.setItem("apiforge.token", "t");
  serve({ "/api/v1/me": { body: user }, "/api/v1/config": devConfig });
  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
  expect(await screen.findByLabelText("Work email")).toBeTruthy();
});

test("moving between sections keeps the request being edited", async () => {
  sessionStorage.setItem("apiforge.token", "t");
  serve({ "/api/v1/me": { body: user } });
  render(<App />);
  await userEvent.type(await screen.findByLabelText("Request URL"), "https://x.test/orders?page=1");
  await userEvent.click(screen.getByRole("link", { name: "History" }));

  expect(screen.getByRole("heading", { name: "History" })).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("https://x.test/orders?page=1");
  expect(screen.getByLabelText<HTMLInputElement>("Parameter 1 key").value).toBe("page");
});

const signedIn = { "/api/v1/me": { body: user } };
const answer = {
  outcome: "response", status: 201, statusText: "Created", headers: [{ key: "x-id", value: "7" }],
  body: { encoding: "utf8", data: '{"ok":true}' }, truncated: false, sizeBytes: 11, timeMs: 42, url: "https://x.test/", redirects: 0,
};
async function openEditor(routes: Record<string, Reply>) {
  sessionStorage.setItem("apiforge.token", "t");
  serve({ ...signedIn, ...routes });
  render(<App />);
  await userEvent.type(await screen.findByLabelText("Request URL"), "https://x.test");
}

test("Send shows the status, time, size, body and headers", async () => {
  await openEditor({ "/api/v1/runs": { body: answer } });
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("201 Created")).toBeTruthy();
  expect(screen.getByText("42 ms")).toBeTruthy();
  expect(screen.getByText("11 B")).toBeTruthy();
  expect(screen.getByLabelText("Response body").textContent).toBe('{\n  "ok": true\n}');
  await userEvent.click(screen.getByRole("button", { name: "Raw" }));
  expect(screen.getByLabelText("Response body").textContent).toBe('{"ok":true}');
  await userEvent.click(screen.getByRole("button", { name: /Response headers/ }));
  expect(screen.getByText("x-id")).toBeTruthy();
});

test("Enter in the URL field sends", async () => {
  await openEditor({ "/api/v1/runs": { body: answer } });
  await userEvent.type(screen.getByLabelText("Request URL"), "{Enter}");
  expect(await screen.findByText("201 Created")).toBeTruthy();
});

test("a target that fails shows why", async () => {
  await openEditor({ "/api/v1/runs": { body: { outcome: "error", code: "host_not_found", message: "Could not find that host.", timeMs: 3 } } });
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("Could not find that host.")).toBeTruthy();
});

test("an expired session on Send keeps the request on screen", async () => {
  await openEditor({ "/api/v1/runs": unauthenticated });
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("Your session is not valid.")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("https://x.test");
});

test("Cancel stops a request", async () => {
  await openEditor({ "/api/v1/runs": "never" });
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  expect(await screen.findByRole("button", { name: "Send" })).toBeTruthy();
});

test("each tab keeps its own response", async () => {
  await openEditor({ "/api/v1/runs": { body: answer } });
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("201 Created");
  await userEvent.click(screen.getByRole("button", { name: "New request" }));
  expect(screen.queryByText("201 Created")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: /^GET https/ }));
  expect(screen.getByText("201 Created")).toBeTruthy();
});

const environment = (over: object) => ({ id: 1, name: "Mine", scope: "personal", teamId: null, teamName: null, canEdit: true, variables: [], ...over });
const mine = environment({ variables: [{ id: 10, key: "host", value: "x.test", isSecret: false }, { id: 11, key: "token", value: null, isSecret: true }] });

test("the chosen environment is sent, shown and remembered", async () => {
  const routes = { "/api/v1/environments": { body: [mine] }, "/api/v1/runs": { body: answer } };
  await openEditor(routes);
  await userEvent.clear(screen.getByLabelText("Request URL"));
  await userEvent.click(screen.getByLabelText("Request URL"));
  await userEvent.paste("{{host}}/{{token}}/{{nope}}");
  const used = screen.getByRole("list", { name: "Variables used" });
  expect(used.textContent).toContain("host has no value");

  await userEvent.selectOptions(await screen.findByLabelText("Personal environment"), "Mine");
  expect(used.textContent).toContain("host = x.test");
  expect(used.textContent).toContain("token = ••••••••");
  expect(used.textContent).toContain("nope has no value");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("201 Created");
  expect(calls.at(-1)!.body.environments).toEqual({ personalId: 1, teamId: null });

  cleanup();
  await openEditor(routes);
  expect((await screen.findByLabelText<HTMLSelectElement>("Personal environment")).value).toBe("1");
});

test("editing keeps a stored secret unless a new value is typed", async () => {
  await openEditor({ "/api/v1/environments": { body: [mine] }, "PUT /api/v1/environments/1": { body: { ...mine, name: "Mine 2" } } });
  await userEvent.click(screen.getByRole("link", { name: "Environments" }));
  await userEvent.click(await screen.findByRole("link", { name: "Mine" }));
  await userEvent.type(screen.getByLabelText("Environment name"), " 2");
  await userEvent.type(screen.getByLabelText("Variable 3 key"), "new");
  await userEvent.type(screen.getByLabelText("Variable 3 value"), "v");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByRole("link", { name: "Mine 2" })).toBeTruthy();
  expect(calls.find((c) => c.body?.variables)!.body).toEqual({
    name: "Mine 2",
    variables: [
      { id: 10, key: "host", value: "x.test", isSecret: false },
      { id: 11, key: "token", isSecret: true },
      { key: "new", value: "v", isSecret: false },
    ],
  });
});

test("unsaved changes and the open request survive moving around", async () => {
  await openEditor({ "/api/v1/environments": { body: [mine] } });
  await userEvent.click(screen.getByRole("link", { name: "Environments" }));
  await userEvent.click(await screen.findByRole("link", { name: "Mine" }));
  await userEvent.type(screen.getByLabelText("Variable 1 value"), "2");
  await userEvent.click(screen.getByRole("link", { name: "History" }));
  expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("https://x.test");
  await userEvent.click(screen.getByRole("link", { name: "Environments" }));
  await userEvent.click(await screen.findByRole("link", { name: /^Mine/ }));
  expect(screen.getByLabelText<HTMLInputElement>("Variable 1 value").value).toBe("x.test2");
});

test("creates an environment and opens it", async () => {
  await openEditor({ "POST /api/v1/environments": { status: 201, body: environment({ id: 5, name: "Staging" }) } });
  await userEvent.click(screen.getByRole("link", { name: "Environments" }));
  await userEvent.type(await screen.findByLabelText("New environment"), "Staging");
  await userEvent.click(screen.getByRole("button", { name: "Create" }));
  expect((await screen.findByLabelText<HTMLInputElement>("Environment name")).value).toBe("Staging");
  expect(calls.find((c) => c.body?.scope)!.body).toEqual({ name: "Staging", scope: "personal" });
});

test("deleting asks first", async () => {
  await openEditor({ "/api/v1/environments": { body: [mine] }, "DELETE /api/v1/environments/1": { status: 200, body: null } });
  await userEvent.click(screen.getByRole("link", { name: "Environments" }));
  await userEvent.click(await screen.findByRole("link", { name: "Mine" }));
  await userEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(screen.getByLabelText("Environment name")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Delete for good" }));
  expect(await screen.findByLabelText("Request URL")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Mine" })).toBeNull();
});

test("an environment that may not be changed is read-only", async () => {
  await openEditor({ "/api/v1/environments": { body: [environment({ scope: "team", teamName: "Payments", canEdit: false, variables: mine.variables })] } });
  await userEvent.click(screen.getByRole("link", { name: "Environments" }));
  await userEvent.click(await screen.findByRole("link", { name: "Mine" }));
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  expect(screen.getByLabelText<HTMLInputElement>("Variable 1 value").disabled).toBe(true);
  expect(screen.queryByLabelText("Variable 3 key")).toBeNull();
});

const person = (userId: number, name: string, role: string) => ({ userId, email: `${name.toLowerCase()}@example.com`, displayName: name, role });
const team = (role: string, members = [person(1, "Asha", role), person(2, "Ben", "member"), person(3, "Chitra", "owner")]) => ({ id: 7, name: "Payments", role, members });
const teamRoutes = (role: string) => ({ "/api/v1/teams": { body: [{ id: 7, name: "Payments", role }] }, "/api/v1/teams/7": { body: team(role) }, "/api/v1/teams/7/channels": { body: { emailAvailable: true, channels: [] } } });
async function openTeam(role: string, routes: Record<string, Reply> = {}) {
  await openEditor({ ...teamRoutes(role), ...routes });
  await userEvent.click(screen.getByRole("link", { name: "Teams" }));
  await userEvent.click(await screen.findByRole("link", { name: "Payments" }));
  await screen.findByText("ben@example.com");
}

test("creating a team opens it", async () => {
  await openEditor({ "POST /api/v1/teams": { status: 201, body: { id: 7, name: "Payments", role: "owner" } }, "/api/v1/teams/7": { body: team("owner") } });
  await userEvent.click(screen.getByRole("link", { name: "Teams" }));
  await userEvent.type(await screen.findByLabelText("New team"), "Payments");
  await userEvent.click(screen.getByRole("button", { name: "Create" }));
  expect(await screen.findByText("ben@example.com")).toBeTruthy();
});

test("an admin adds people and changes roles, but not owners", async () => {
  const after = team("admin", [...team("admin").members, person(4, "Dev", "viewer")]);
  await openTeam("admin", {
    "POST /api/v1/teams/7/members": { status: 201, body: after },
    "PUT /api/v1/teams/7/members/2": { body: team("admin", [person(1, "Asha", "admin"), person(2, "Ben", "viewer")]) },
  });
  expect(screen.queryByLabelText("Role of Chitra")).toBeNull();
  const choices = [...screen.getByLabelText<HTMLSelectElement>("Role of the new member").options].map((o) => o.value);
  expect(choices).toEqual(["admin", "member", "viewer"]);

  await userEvent.type(screen.getByLabelText("Add by email"), "dev@example.com");
  await userEvent.selectOptions(screen.getByLabelText("Role of the new member"), "viewer");
  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText("dev@example.com")).toBeTruthy();
  expect(calls.find((c) => c.path.endsWith("/members"))!.body).toEqual({ email: "dev@example.com", role: "viewer" });

  await userEvent.selectOptions(screen.getByLabelText("Role of Ben"), "viewer");
  await vi.waitFor(() => expect(calls.find((c) => c.path.endsWith("/members/2"))!.body).toEqual({ role: "viewer" }));
});

test("a refused change says why", async () => {
  await openTeam("owner", { "POST /api/v1/teams/7/members": { status: 404, body: { error: { code: "unknown_user", message: "Ask them to sign in once." } } } });
  await userEvent.type(screen.getByLabelText("Add by email"), "new@example.com");
  await userEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(await screen.findByText("Ask them to sign in once.")).toBeTruthy();
});

test("a member sees the team and can only leave it", async () => {
  await openTeam("member", { "DELETE /api/v1/teams/7/members/1": { body: null } });
  expect(screen.queryByLabelText("Add by email")).toBeNull();
  expect(screen.queryByLabelText("Role of Ben")).toBeNull();
  expect(screen.queryByRole("button", { name: "Delete team" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Leave team" }));
  await userEvent.click(screen.getByRole("button", { name: "Leave Payments" }));
  await vi.waitFor(() => expect(screen.queryByText("ben@example.com")).toBeNull());
  expect(calls.some((c) => c.path === "/api/v1/teams/7/members/1")).toBe(true);
});

const savedContent = {
  method: "GET", url: "https://x.test/orders", params: [], headers: [], auth: { type: "none" }, body: { type: "none" },
};
const collection = (over: object = {}) => ({
  id: 3, name: "Orders", teamId: null, teamName: null, ownerName: null, access: "admin", canEdit: true, canLeave: false, forkedFromId: null,
  folders: [{ id: 8, parentId: null, name: "Admin" }, { id: 9, parentId: 8, name: "Refunds" }],
  requests: [{ id: 20, folderId: 9, name: "Get order", method: "GET", version: 2 }],
  ...over,
});
const savedRequest = (over: object = {}) => ({
  id: 20, collectionId: 3, name: "Get order", canEdit: true, content: savedContent,
  version: { number: 2, comment: "c", isBreakingChange: false, createdBy: "Asha", createdAt: "2026-12-23T00:00:00.000Z" }, ...over,
});

test("a request is saved into a folder with a comment", async () => {
  await openEditor({
    "/api/v1/collections": { body: [collection()] },
    "POST /api/v1/collections/3/requests": { status: 201, body: savedRequest({ id: 21, name: "Ping", version: { ...savedRequest().version, number: 1 } }) },
  });
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await userEvent.type(screen.getByLabelText("Request name"), "Ping");
  await userEvent.selectOptions(screen.getByLabelText("Save in"), "Orders / Admin / Refunds");
  await userEvent.click(screen.getByRole("button", { name: "Save request" }));
  expect(await screen.findByText("Version 1")).toBeTruthy();
  const call = calls.find((c) => c.path === "/api/v1/collections/3/requests")!;
  expect(call.body).toMatchObject({ name: "Ping", folderId: 9, comment: "First version", content: { method: "GET", url: "https://x.test" } });
  expect(screen.queryByLabelText("Request name")).toBeNull();
});

test("a saved request opens from the tree, and a change is saved as a new version", async () => {
  await openEditor({
    "/api/v1/collections": { body: [collection()] },
    "/api/v1/requests/20": { body: savedRequest() },
    "POST /api/v1/requests/20/versions": { status: 201, body: savedRequest({ content: { ...savedContent, method: "PUT" }, version: { ...savedRequest().version, number: 3 } }) },
  });
  await userEvent.click(await screen.findByRole("button", { name: "GET Get order" }));
  expect(await screen.findByText("Version 2")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("https://x.test/orders");
  expect(screen.queryByText("Unsaved changes")).toBeNull();

  await userEvent.selectOptions(screen.getByLabelText("Method"), "PUT");
  expect(screen.getByText("Unsaved changes")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  await userEvent.type(screen.getByLabelText("What changed"), "Use PUT");
  await userEvent.click(screen.getByLabelText("This is a breaking change"));
  await userEvent.click(screen.getByRole("button", { name: "Save version" }));
  expect(await screen.findByText("Version 3")).toBeTruthy();
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  expect(calls.find((c) => c.path.endsWith("/versions"))!.body).toMatchObject({ comment: "Use PUT", isBreakingChange: true, content: { method: "PUT" } });
});

test("a read-only request can only be saved as a new one", async () => {
  await openEditor({
    "/api/v1/collections": { body: [collection({ canEdit: false }), collection({ id: 4, name: "Mine", folders: [], requests: [] })] },
    "/api/v1/requests/20": { body: savedRequest({ canEdit: false }) },
  });
  await userEvent.click(await screen.findByRole("button", { name: "GET Get order" }));
  await screen.findByText("Version 2");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.queryByLabelText("What changed")).toBeNull();
  expect([...screen.getByLabelText<HTMLSelectElement>("Save in").options].map((o) => o.text)).toEqual(["Mine"]);
});

test("saving a typed credential comes with a warning, a variable does not", async () => {
  await openEditor({ "/api/v1/collections": { body: [collection()] } });
  await userEvent.click(screen.getByRole("button", { name: "Auth" }));
  await userEvent.selectOptions(screen.getByLabelText("Auth type"), "bearer");
  await userEvent.click(screen.getByLabelText("Token"));
  await userEvent.paste("abc");
  await userEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByText(/can see the credentials/)).toBeTruthy();
  await userEvent.clear(screen.getByLabelText("Token"));
  await userEvent.click(screen.getByLabelText("Token"));
  await userEvent.paste("{{token}}");
  expect(screen.queryByText(/can see the credentials/)).toBeNull();
});

test("a collection can be created and given folders", async () => {
  let created = false;
  await openEditor({
    "/api/v1/collections": { get body() { return created ? [collection({ folders: [], requests: [] })] : []; } } as Reply,
    "POST /api/v1/collections": { status: 201, get body() { created = true; return { id: 3 }; } } as Reply,
    "POST /api/v1/collections/3/folders": { status: 201, body: { id: 8 } },
  });
  await userEvent.type(await screen.findByLabelText("New collection"), "Orders");
  await userEvent.click(screen.getByRole("button", { name: "Create" }));
  await userEvent.type(await screen.findByLabelText("New folder"), "Admin");
  await userEvent.click(screen.getByRole("button", { name: "Add folder" }));
  await vi.waitFor(() => expect(calls.find((c) => c.path.endsWith("/folders"))!.body).toEqual({ name: "Admin", parentId: null }));
});

const versionRoutes = {
  "/api/v1/collections": { body: [collection()] },
  "/api/v1/requests/20": { body: savedRequest() },
  "/api/v1/requests/20/versions": {
    body: [
      { number: 2, comment: "Use the new path", isBreakingChange: true, createdBy: "Ben", createdAt: "2026-12-23T10:00:00.000Z", commentCount: 1 },
      { number: 1, comment: "First version", isBreakingChange: false, createdBy: "Asha", createdAt: "2026-12-22T10:00:00.000Z", commentCount: 0 },
    ],
  },
  "/api/v1/requests/20/versions/2": { body: { number: 2, content: savedContent, comments: [{ id: 1, body: "Looks good", author: "Asha", isMine: true, createdAt: "2026-12-23T11:00:00.000Z" }] } },
  "/api/v1/requests/20/versions/1": { body: { number: 1, content: { ...savedContent, url: "https://x.test/old" }, comments: [] } },
};
async function openVersions(routes: Record<string, Reply> = {}) {
  await openEditor({ ...versionRoutes, ...routes });
  await userEvent.click(await screen.findByRole("button", { name: "GET Get order" }));
  await userEvent.click(await screen.findByRole("button", { name: "See all versions" }));
  await screen.findByText("Use the new path");
}

test("the newest version is compared with the one before it", async () => {
  await openVersions();
  const changes = await screen.findByLabelText("Changes from version 1 to version 2");
  expect(changes.textContent).toContain("GET https://x.test/old");
  expect(changes.textContent).toContain("GET https://x.test/orders");
  expect(screen.getByText("Breaking")).toBeTruthy();
  expect(screen.getByText("Looks good")).toBeTruthy();
});

test("an earlier version opens as unsaved changes, ready to save again", async () => {
  await openVersions();
  await userEvent.click(screen.getByRole("button", { name: /^Version 1/ }));
  expect(await screen.findByText("This is the first version.")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Open version 1 in a new tab" }));
  expect(await screen.findByText("Unsaved changes")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("https://x.test/old");
});

test("comments can be added and one's own deleted", async () => {
  await openVersions({ "POST /api/v1/requests/20/versions/2/comments": { status: 201, body: { id: 2 } }, "DELETE /api/v1/requests/20/versions/2/comments/1": { body: null } });
  await userEvent.type(await screen.findByLabelText("Add a comment"), "Thanks");
  await userEvent.click(screen.getByRole("button", { name: "Comment" }));
  await vi.waitFor(() => expect(calls.find((c) => c.path.endsWith("/comments"))!.body).toEqual({ body: "Thanks" }));
  await userEvent.click(screen.getByRole("button", { name: "Delete comment" }));
  await vi.waitFor(() => expect(calls.some((c) => c.path.endsWith("/comments/1"))).toBe(true));
});

const payments = { id: 3, name: "Payments", role: "member" };
const postmanFile = (content: string) => new File([content], "shop.json", { type: "application/json" });

test("importing a Postman collection says what came over and what did not", async () => {
  await openEditor({
    "/api/v1/teams": { body: [payments] },
    "/api/v1/collections/import": {
      status: 201,
      body: {
        id: 9, name: "Shop", folderCount: 1, requestCount: 2, environmentName: "Shop",
        warnings: [{ message: "Auth of type oauth2 is not supported yet, so these have no auth", requests: ["Ping"] }],
      },
    },
  });
  await userEvent.click(screen.getByText("Import a collection"));
  await userEvent.selectOptions(screen.getByLabelText("Who can use the import"), "Payments");
  const lists = () => calls.filter((c) => c.path === "/api/v1/collections" || c.path === "/api/v1/environments").length;
  const before = lists();
  await userEvent.upload(screen.getByLabelText("Collection file"), postmanFile('{"info":{"name":"Shop"}}'));

  const result = await screen.findByRole("status", { name: "Import result" });
  expect(result.textContent).toContain("Imported 2 requests and 1 folder into Shop");
  expect(result.textContent).toContain("environment Shop");
  expect(result.textContent).toContain("oauth2");
  expect(result.textContent).toContain("Ping");
  expect(calls.find((c) => c.path.endsWith("/import"))!.body).toEqual({ teamId: 3, file: '{"info":{"name":"Shop"}}' });
  expect(lists()).toBe(before + 2);
  await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("status", { name: "Import result" })).toBeNull();
});

test("a file that cannot be imported says why", async () => {
  await openEditor({ "/api/v1/collections/import": { status: 400, body: { error: { code: "invalid_file", message: "This is not a Postman collection." } } } });
  await userEvent.click(screen.getByText("Import a collection"));
  await userEvent.upload(screen.getByLabelText("Collection file"), postmanFile("x".repeat(10_000_001)));
  expect((await screen.findByRole("alert")).textContent).toContain("10 MB");
  expect(calls.some((c) => c.path.endsWith("/import"))).toBe(false);
  await userEvent.upload(screen.getByLabelText("Collection file"), postmanFile("{}"));
  expect(await screen.findByText("This is not a Postman collection.")).toBeTruthy();
});

test("pasting a cURL command into the URL field opens it as a request", async () => {
  await openEditor({});
  const field = screen.getByLabelText<HTMLInputElement>("Request URL");
  await userEvent.click(field);
  await userEvent.paste("curl -k https://y.test/orders \\\n  -H 'content-type: application/json' -d '{\"a\":1}'");
  expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("https://y.test/orders");
  expect(screen.getByLabelText<HTMLSelectElement>("Method").value).toBe("POST");
  expect(screen.getByText(/--insecure/)).toBeTruthy();
  // What was being edited is still there, in its own tab.
  await userEvent.click(screen.getByRole("button", { name: "GET https://x.test" }));
  expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("https://x.test");
  expect(screen.queryByText(/--insecure/)).toBeNull();

  await userEvent.click(screen.getByLabelText("Request URL"));
  await userEvent.paste("curl -X POST");
  expect(screen.getByRole("alert").textContent).toContain("URL");
  expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("https://x.test");
});

const pastRun = {
  id: 7, method: "POST", url: "https://x.test/orders?page=1", status: 201, timeMs: 42, executedAt: new Date().toISOString(),
  request: {
    method: "POST", url: "{{host}}/orders?page=1", headers: [{ key: "X-A", value: "1" }],
    auth: { type: "bearer", token: "" }, body: { type: "json", content: '{"a":1}' },
  },
  leftOut: ["credentials"],
  environments: [{ scope: "personal", name: "Staging" }],
  variables: [{ key: "host", value: "https://x.test", isSecret: false }, { key: "token", value: null }],
  result: answer,
};
const { id, method, url, status, timeMs, executedAt } = pastRun;
const historyRoutes = {
  "/api/v1/history": { body: { entries: [{ id, method, url, status, timeMs, executedAt }], nextBefore: 7 } },
  "/api/v1/history?before=7": { body: { entries: [{ id: 5, method: "GET", url: "https://x.test/down", status: null, timeMs: 3, executedAt: "2026-01-02T10:00:00.000Z" }], nextBefore: null } },
  "/api/v1/history/7": { body: pastRun },
};

test("history shows what was sent, with which variables, and what came back", async () => {
  await openEditor(historyRoutes);
  await userEvent.click(screen.getByRole("link", { name: "History" }));
  await userEvent.click(await screen.findByRole("link", { name: "POST https://x.test/orders?page=1 201" }));
  expect(screen.getByRole("heading", { name: "Today" })).toBeTruthy();
  expect(await screen.findByText("201 Created")).toBeTruthy();
  expect(screen.getByText(/Staging/)).toBeTruthy();
  const variables = screen.getByRole("table", { name: "Variables used" });
  expect(variables.textContent).toContain("https://x.test");
  expect(variables.textContent).toContain("Secret, not shown");

  await userEvent.click(screen.getByRole("button", { name: "Show older" }));
  expect(await screen.findByRole("link", { name: "GET https://x.test/down Failed" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
});

test("a past request opens in a new tab, ready to send again", async () => {
  await openEditor(historyRoutes);
  await userEvent.click(screen.getByRole("link", { name: "History" }));
  await userEvent.click(await screen.findByRole("link", { name: /^POST/ }));
  expect((await screen.findByText(/credentials/)).textContent).toContain("not kept");
  await userEvent.click(screen.getByRole("button", { name: "Open in a new tab" }));
  expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("{{host}}/orders?page=1");
  expect(screen.getByLabelText<HTMLInputElement>("Parameter 1 key").value).toBe("page");
  await userEvent.click(screen.getByRole("button", { name: "Body" }));
  expect(screen.getByLabelText<HTMLTextAreaElement>("Request body").value).toBe('{"a":1}');
});

test("sending a request refreshes history", async () => {
  await openEditor({ ...historyRoutes, "/api/v1/runs": { body: answer } });
  await userEvent.click(screen.getByRole("link", { name: "History" }));
  await screen.findByRole("link", { name: /^POST/ });
  const loads = () => calls.filter((c) => c.path === "/api/v1/history").length;
  const before = loads();
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  await vi.waitFor(() => expect(loads()).toBe(before + 1));
});

test("history can be deleted, one request or all of it", async () => {
  await openEditor({ ...historyRoutes, "DELETE /api/v1/history/7": { body: null }, "DELETE /api/v1/history": { body: null } });
  await userEvent.click(screen.getByRole("link", { name: "History" }));
  await userEvent.click(await screen.findByRole("link", { name: /^POST/ }));
  await userEvent.click(await screen.findByRole("button", { name: "Delete from history" }));
  await vi.waitFor(() => expect(window.location.pathname).toBe("/history"));
  await userEvent.click(screen.getByRole("button", { name: "Clear history" }));
  const before = calls.length;
  await userEvent.click(screen.getByRole("button", { name: "Delete everything" }));
  await vi.waitFor(() => expect(calls.slice(before).map((c) => c.path)).toContain("/api/v1/history"));
});

test("files can be chosen for form-data and are sent", async () => {
  await openEditor({ "/api/v1/runs": { body: answer } });
  await userEvent.selectOptions(screen.getByLabelText("Method"), "POST");
  await userEvent.click(screen.getByRole("button", { name: "Body" }));
  await userEvent.selectOptions(screen.getByLabelText("Body type"), "form-data");
  await userEvent.type(screen.getByLabelText("Field 1 key"), "note");
  await userEvent.type(screen.getByLabelText("Field 1 value"), "hi");
  await userEvent.type(screen.getByLabelText("Field 2 key"), "photo");
  await userEvent.selectOptions(screen.getByLabelText("Field 2 type"), "File");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect((await screen.findByRole("alert")).textContent).toContain("photo");
  expect(calls.some((c) => c.path === "/api/v1/runs")).toBe(false);

  await userEvent.upload(screen.getByLabelText("Field 2 file"), new File(["PNG"], "a.png", { type: "image/png" }));
  expect(screen.getByText("a.png")).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("201 Created")).toBeTruthy();
  expect(calls.find((c) => c.path === "/api/v1/runs")!.body.body).toEqual({
    type: "form-data",
    fields: [{ key: "note", value: "hi" }, { key: "photo", file: { name: "a.png", type: "image/png", data: "UE5H" } }],
  });
});

test("a file can be sent as the whole body", async () => {
  await openEditor({ "/api/v1/runs": { body: answer } });
  await userEvent.click(screen.getByRole("button", { name: "Body" }));
  await userEvent.selectOptions(screen.getByLabelText("Body type"), "binary");
  await userEvent.upload(screen.getByLabelText("File to send"), new File(["PNG"], "a.png"));
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("201 Created");
  expect(calls.find((c) => c.path === "/api/v1/runs")!.body.body).toMatchObject({ type: "binary", file: { name: "a.png", data: "UE5H" } });
});

const permission = { id: 1, kind: "user", name: "Ben", email: "ben@example.com", teamId: null, permission: "viewer" };

test("an admin shares a collection with a person or a team, and takes it back", async () => {
  await openEditor({
    "/api/v1/collections": { body: [collection()] },
    "/api/v1/teams": { body: [{ id: 3, name: "Payments", role: "viewer" }] },
    "/api/v1/collections/3/permissions": { body: [permission] },
    "POST /api/v1/collections/3/permissions": { body: [permission, { id: 2, kind: "team", name: "Payments", email: null, teamId: 3, permission: "editor" }] },
    "DELETE /api/v1/collections/3/permissions/1": { body: null },
  });
  await userEvent.click(await screen.findByRole("link", { name: "Manage Orders" }));
  await userEvent.type(await screen.findByLabelText("Share with"), "ben@example.com");
  await userEvent.click(screen.getByRole("button", { name: "Share" }));
  const posts = () => calls.filter((c) => c.path.endsWith("/permissions") && c.body).map((c) => c.body);
  await vi.waitFor(() => expect(posts()).toEqual([{ email: "ben@example.com", permission: "viewer" }]));

  await userEvent.selectOptions(await screen.findByLabelText("Person or team"), "Payments");
  await userEvent.selectOptions(screen.getByLabelText("Permission for them"), "Editor");
  await userEvent.click(screen.getByRole("button", { name: "Share" }));
  await vi.waitFor(() => expect(posts()[1]).toEqual({ teamId: 3, permission: "editor" }));

  await userEvent.selectOptions(screen.getByLabelText("Permission of Ben"), "Admin");
  await vi.waitFor(() => expect(posts()[2]).toEqual({ email: "ben@example.com", permission: "admin" }));
  await userEvent.click(screen.getByRole("button", { name: "Stop sharing with Ben" }));
  await vi.waitFor(() => expect(calls.some((c) => c.path === "/api/v1/collections/3/permissions/1")).toBe(true));
});

test("a viewer can fork a shared collection but not change it", async () => {
  const source = collection({ ownerName: "Ben", access: "viewer", canEdit: false });
  let forked = false;
  await openEditor({
    "/api/v1/collections": { get body() { return forked ? [source, collection({ id: 9, name: "My orders", forkedFromId: 3 })] : [source]; } } as Reply,
    "POST /api/v1/collections/3/fork": { status: 201, get body() { forked = true; return { id: 9 }; } } as Reply,
    "/api/v1/collections/9/permissions": { body: [] },
  });
  expect((await screen.findAllByText(/Ben/)).length).toBeGreaterThan(0);
  await userEvent.click(screen.getByRole("link", { name: "Details of Orders" }));
  expect(await screen.findByRole("heading", { name: "Orders" })).toBeTruthy();
  for (const name of ["Add folder", "Share", "Delete collection"]) expect(screen.queryByRole("button", { name })).toBeNull();

  const name = screen.getByLabelText<HTMLInputElement>("Name of the fork");
  expect(name.value).toBe("Orders fork");
  await userEvent.clear(name);
  await userEvent.type(name, "My orders");
  await userEvent.click(screen.getByRole("button", { name: "Fork" }));
  expect(await screen.findByText(/Forked from Orders/)).toBeTruthy();
  expect(calls.find((c) => c.path.endsWith("/fork"))!.body).toEqual({ name: "My orders", teamId: null });
});

test("a person can remove a collection that was shared with them from their list", async () => {
  await openEditor({
    "/api/v1/collections": { body: [collection({ ownerName: "Ben", access: "editor", canLeave: true })] },
    "DELETE /api/v1/collections/3/permissions/me": { body: null },
  });
  await userEvent.click(await screen.findByRole("link", { name: "Manage Orders" }));
  expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
  await userEvent.click(await screen.findByRole("button", { name: "Leave collection" }));
  await userEvent.click(screen.getByRole("button", { name: "Leave Orders" }));
  await vi.waitFor(() => expect(window.location.pathname).toBe("/collections"));
});

const channel = (id: number, type: string, label: string, more = {}) => ({ id, type, label, isEnabled: true, lastDelivery: null, ...more });

test("an admin adds, tests, pauses and removes notification channels", async () => {
  const lastDelivery = { status: "failed", error: "Mailbox unavailable", at: "2026-12-23T10:00:00Z" };
  const list = { emailAvailable: true, channels: [channel(4, "email", "pay@example.com", { lastDelivery })] };
  await openTeam("admin", {
    "/api/v1/teams/7/channels": { body: list },
    "POST /api/v1/teams/7/channels": { status: 201, body: { id: 5 } },
    "POST /api/v1/teams/7/channels/4/test": { body: null },
    "PATCH /api/v1/teams/7/channels/4": { body: null },
    "DELETE /api/v1/teams/7/channels/4": { body: null },
  });
  expect(await screen.findByText(/Mailbox unavailable/)).toBeTruthy();

  await userEvent.type(screen.getByLabelText("Slack webhook"), "https://hooks.slack.com/services/T/B/x");
  await userEvent.click(screen.getByRole("button", { name: "Add channel" }));
  expect(calls).toContainEqual(expect.objectContaining({ path: "/api/v1/teams/7/channels", body: { type: "slack", target: "https://hooks.slack.com/services/T/B/x" } }));
  await vi.waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Slack webhook").value).toBe(""));

  await userEvent.selectOptions(screen.getByLabelText("Kind of channel"), "email");
  expect(screen.getByLabelText("Email address")).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Send a test to pay@example.com" }));
  expect(await screen.findByText("Test message sent to pay@example.com.")).toBeTruthy();
  await userEvent.click(screen.getByRole("checkbox", { name: "Notify pay@example.com" }));
  await vi.waitFor(() => expect(calls).toContainEqual(expect.objectContaining({ path: "/api/v1/teams/7/channels/4", body: { isEnabled: false } })));
  list.channels = [];
  await userEvent.click(screen.getByRole("button", { name: "Remove pay@example.com" }));
  await vi.waitFor(() => expect(screen.queryByText("pay@example.com")).toBeNull());
});

test("a failed test message says why", async () => {
  await openTeam("owner", {
    "/api/v1/teams/7/channels": { body: { emailAvailable: false, channels: [channel(4, "slack", "Slack webhook ending in 1234")] } },
    "POST /api/v1/teams/7/channels/4/test": { status: 502, body: { error: { code: "delivery_failed", message: "Slack answered with 404" } } },
  });
  await userEvent.click(await screen.findByRole("button", { name: "Send a test to Slack webhook ending in 1234" }));
  expect(await screen.findByText("Slack answered with 404")).toBeTruthy();
  // Without a mail server there is only one kind to choose.
  expect(screen.queryByLabelText("Kind of channel")).toBeNull();
});

test("members do not see notification channels", async () => {
  await openTeam("member");
  expect(screen.queryByRole("heading", { name: "Notifications" })).toBeNull();
  expect(calls.some((c) => c.path.endsWith("/channels"))).toBe(false);
});

test("a viewer downloads a collection as a Postman file", async () => {
  const file = { info: { name: "Orders/EU" }, item: [] };
  await openEditor({
    "/api/v1/collections": { body: [collection({ name: "Orders/EU", access: "viewer", canEdit: false })] },
    "/api/v1/collections/3/export": { body: file },
  });
  let saved: { name: string; blob: Blob } | undefined;
  let blob: Blob;
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => ((blob = b), "blob:x"), revokeObjectURL: () => {} }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved = { name: this.download, blob };
  });
  await userEvent.click(await screen.findByRole("link", { name: "Details of Orders/EU" }));
  await userEvent.click(await screen.findByRole("button", { name: "Download Postman file" }));
  await vi.waitFor(() => expect(saved?.name).toBe("Orders-EU.postman_collection.json"));
  click.mockRestore();
  expect(JSON.parse(await saved!.blob.text())).toEqual(file);
});

test("requests and folders move to another folder", async () => {
  await openEditor({
    "/api/v1/collections": { body: [collection({ folders: [{ id: 8, parentId: null, name: "Admin" }, { id: 9, parentId: 8, name: "Refunds" }, { id: 12, parentId: null, name: "Old" }] })] },
    "PATCH /api/v1/requests/20": { status: 204, body: null },
    "PATCH /api/v1/folders/8": { status: 400, body: { error: { code: "too_deep", message: "Too deep" } } },
  });
  await userEvent.click(await screen.findByRole("link", { name: "Manage Orders" }));
  const place = await screen.findByLabelText<HTMLSelectElement>("Folder of request Get order");
  expect(place.selectedOptions[0]!.text).toBe("In Admin / Refunds");
  await userEvent.selectOptions(place, "At the top");
  expect(calls).toContainEqual(expect.objectContaining({ path: "/api/v1/requests/20", body: { folderId: null } }));

  // Not into itself or a folder inside it.
  const inside = screen.getByLabelText<HTMLSelectElement>("Place of folder Admin");
  expect([...inside.options].map((o) => o.text)).toEqual(["At the top", "In Old"]);
  await vi.waitFor(() => expect(inside.disabled).toBe(false));
  await userEvent.selectOptions(inside, "In Old");
  expect(calls).toContainEqual(expect.objectContaining({ path: "/api/v1/folders/8", body: { parentId: 12 } }));
  expect(await screen.findByText("Too deep")).toBeTruthy();
  expect(inside.selectedOptions[0]!.text).toBe("At the top");
});

test("the OpenAPI download says what has no place in the file", async () => {
  const file = { openapi: "3.0.3" };
  await openEditor({
    "/api/v1/collections": { body: [collection({ name: "Orders" })] },
    "/api/v1/collections/3/export/openapi": { body: { file, warnings: [{ message: "Left out, because there is no URL", requests: ["Draft"] }] } },
  });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
  let name = "";
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    name = this.download;
  });
  await userEvent.click(await screen.findByRole("link", { name: "Manage Orders" }));
  await userEvent.click(await screen.findByRole("button", { name: "Download OpenAPI file" }));
  expect((await screen.findByText(/there is no URL/)).textContent).toContain("Draft");
  expect(name).toBe("Orders.openapi.json");
  click.mockRestore();
});

const listing = { id: 40, name: "Billing", description: "Invoices and refunds", owner: "Finance", requestCount: 1 };

test("a person finds a published collection, opens a request from it and forks it", async () => {
  await openEditor({
    "/api/v1/marketplace?q=": { body: { collections: [listing, { ...listing, id: 41, name: "Other" }], hasMore: false } },
    "/api/v1/marketplace?q=bill": { body: { collections: [listing], hasMore: false } },
    "/api/v1/marketplace/40": { body: { ...listing, folders: [], requests: [{ id: 50, folderId: null, name: "Get invoice", method: "GET", version: 3 }] } },
    "/api/v1/marketplace/requests/50": { body: { name: "Get invoice", content: { ...savedContent, url: "https://x.test/invoices" } } },
    "/api/v1/collections/40/fork": { status: 201, body: { id: 60 } },
  });
  await userEvent.click(screen.getByRole("link", { name: "Marketplace" }));
  expect(await screen.findByRole("link", { name: /Other/ })).toBeTruthy();
  await userEvent.type(screen.getByLabelText("Search the marketplace"), "bill");
  await vi.waitFor(() => expect(screen.queryByRole("link", { name: /Other/ })).toBeNull());

  await userEvent.click(screen.getByRole("link", { name: /Billing/ }));
  expect(await screen.findByRole("heading", { name: "Billing" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Delete|Share|Rename/ })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Fork" }));
  await vi.waitFor(() => expect(calls.find((c) => c.path === "/api/v1/collections/40/fork")?.body).toEqual({ name: "Billing fork", teamId: null }));

  await userEvent.click(screen.getByRole("link", { name: "Marketplace" }));
  await userEvent.click(await screen.findByRole("link", { name: /Billing/ }));
  await userEvent.click(await screen.findByRole("button", { name: /Get invoice/ }));
  await vi.waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("https://x.test/invoices"));
});

test("an admin publishes a collection and takes it back", async () => {
  const publication = { isPublic: false, description: null as string | null };
  await openEditor({
    "/api/v1/collections": { body: [collection()] },
    "/api/v1/collections/3/permissions": { body: [] },
    "/api/v1/collections/3/publication": { body: publication },
    "PUT /api/v1/collections/3/publication": { body: null },
    "DELETE /api/v1/collections/3/publication": { body: null },
  });
  await userEvent.click(await screen.findByRole("link", { name: "Manage Orders" }));
  await userEvent.type(await screen.findByLabelText("Description"), "All about orders");
  Object.assign(publication, { isPublic: true, description: "All about orders" });
  await userEvent.click(screen.getByRole("button", { name: "Publish" }));
  await vi.waitFor(() => expect(calls).toContainEqual(expect.objectContaining({ path: "/api/v1/collections/3/publication", body: { description: "All about orders" } })));
  Object.assign(publication, { isPublic: false });
  await userEvent.click(await screen.findByRole("button", { name: "Stop publishing" }));
  expect(await screen.findByRole("button", { name: "Publish" })).toBeTruthy();
});

const activityEntry = (id: number, action: string, details: object = {}) => ({ id, at: "2026-12-23T10:00:00Z", actor: "Asha", action, subject: "Orders", details });

test("an admin reads the activity of the team, page by page", async () => {
  await openTeam("admin", {
    "/api/v1/teams/7/activity?show=changes": { body: { entries: [activityEntry(9, "collection.deleted")], nextBefore: 9 } },
    "/api/v1/teams/7/activity?show=changes&before=9": { body: { entries: [activityEntry(8, "collection.created")], nextBefore: null } },
    "/api/v1/teams/7/activity?show=secrets": { body: { entries: [activityEntry(5, "secret.used", { keys: ["token"], method: "GET", host: "x.test" })], nextBefore: null } },
  });
  await userEvent.click(screen.getByRole("link", { name: "See activity" }));
  expect(await screen.findByText(/deleted the collection Orders/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Show older" }));
  expect(await screen.findByText(/created the collection Orders/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Show older" })).toBeNull();
  await userEvent.selectOptions(screen.getByLabelText("Show"), "Use of secrets");
  expect(await screen.findByText(/used token from Orders/)).toBeTruthy();
});

test("only platform administrators have a section for all activity", async () => {
  await openTeam("member");
  expect(screen.queryByRole("link", { name: "See activity" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Activity" })).toBeNull();
  cleanup();
  await openEditor({ "/api/v1/me": { body: { ...user, isPlatformAdmin: true } }, "/api/v1/activity?show=changes": { body: { entries: [], nextBefore: null } } });
  await userEvent.click(screen.getByRole("link", { name: "Activity" }));
  expect(await screen.findByText("Nothing yet.")).toBeTruthy();
});

const users = {
  outcome: "described",
  services: [{
    name: "acme.Users",
    methods: [
      { name: "Get", clientStreaming: false, serverStreaming: false, example: '{\n  "id": ""\n}' },
      { name: "Watch", clientStreaming: false, serverStreaming: true, example: "{}" },
    ],
  }],
};
const grpcAnswer = { ...answer, protocol: "grpc", status: 5, statusText: "NOT_FOUND", message: "no such user", body: { encoding: "utf8", data: "" } };
async function openGrpc(routes: Record<string, Reply>) {
  await openEditor(routes);
  await userEvent.selectOptions(screen.getByLabelText("Method"), "GRPC");
  await userEvent.clear(screen.getByLabelText("Request URL"));
  await userEvent.type(screen.getByLabelText("Request URL"), "api.x.test:443");
}
const sentTo = (path: string) => calls.filter((c) => c.path === path).map((c) => (c as { body?: any }).body);

test("a gRPC method is chosen from what the server lists, and called", async () => {
  await openGrpc({ "/api/v1/grpc/describe": { body: users }, "/api/v1/runs": { body: grpcAnswer } });
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("Choose a method to call first.")).toBeTruthy();

  await userEvent.click(screen.getByRole("button", { name: "Load methods from server" }));
  await userEvent.selectOptions(await screen.findByLabelText("gRPC method"), "acme.Users/Get");
  const message = screen.getByLabelText<HTMLTextAreaElement>("Message");
  expect(message.value).toBe('{\n  "id": ""\n}');

  // What was typed stays, only an untouched example is replaced.
  await userEvent.selectOptions(screen.getByLabelText("gRPC method"), "acme.Users/Watch");
  expect(message.value).toBe("{}");
  expect(screen.getByText(/answers with a stream/)).toBeTruthy();
  await userEvent.clear(message);
  await userEvent.click(message);
  await userEvent.paste('{"id":"7"}');
  await userEvent.selectOptions(screen.getByLabelText("gRPC method"), "acme.Users/Get");
  expect(message.value).toBe('{"id":"7"}');

  await userEvent.click(screen.getByRole("button", { name: "Metadata" }));
  await userEvent.type(screen.getByLabelText("Metadata 1 key"), "x-a");
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText("5 NOT_FOUND")).toBeTruthy();
  expect(screen.getByText("no such user")).toBeTruthy();
  expect(sentTo("/api/v1/runs")).toEqual([{
    method: "GRPC", url: "api.x.test:443", headers: [{ key: "x-a", value: "" }], auth: { type: "none" },
    body: { type: "json", content: '{"id":"7"}' }, grpc: { service: "acme.Users", method: "Get", protos: [] },
    environments: { personalId: null, teamId: null },
  }]);
});

test("methods can come from .proto files, which stay with the request", async () => {
  await openGrpc({ "/api/v1/grpc/describe": { body: users }, "/api/v1/runs": { body: grpcAnswer } });
  await userEvent.upload(screen.getByLabelText("Choose .proto files"), [new File(["one"], "users.proto"), new File(["two"], "types.proto")]);
  await userEvent.selectOptions(await screen.findByLabelText("gRPC method"), "acme.Users/Get");
  const protos = [{ name: "users.proto", content: "one" }, { name: "types.proto", content: "two" }];
  expect(sentTo("/api/v1/grpc/describe").at(-1)).toMatchObject({ url: "api.x.test:443", protos });

  await userEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText("5 NOT_FOUND");
  expect(sentTo("/api/v1/runs")[0].grpc.protos).toEqual(protos);

  await userEvent.click(screen.getByRole("button", { name: "Remove users.proto" }));
  await userEvent.click(screen.getByRole("button", { name: "Remove types.proto" }));
  expect(screen.getByRole("button", { name: "Load methods from server" })).toBeTruthy();
});

test("says why methods could not be listed", async () => {
  await openGrpc({ "/api/v1/grpc/describe": { body: { outcome: "error", code: "no_reflection", message: "Choose its .proto files instead." } } });
  await userEvent.click(screen.getByRole("button", { name: "Load methods from server" }));
  expect(await screen.findByText("Choose its .proto files instead.")).toBeTruthy();
});

test("history shows a gRPC call and opens it again", async () => {
  sessionStorage.setItem("apiforge.token", "t");
  const entry = { id: 4, method: "GRPC", url: "h:443/acme.Users/Get", status: 0, timeMs: 5, executedAt: "2026-12-23T10:00:00Z" };
  const request = { method: "GRPC", url: "h:443", headers: [], auth: { type: "none" }, body: { type: "json", content: '{"id":"7"}' }, grpc: { service: "acme.Users", method: "Get", protos: [] } };
  serve({
    ...signedIn,
    "/api/v1/history": { body: { entries: [entry], nextBefore: null } },
    "/api/v1/history/4": { body: { ...entry, request, leftOut: ["protos"], environments: [], variables: [], result: { ...grpcAnswer, status: 0, statusText: "OK", message: undefined } } },
  });
  window.history.replaceState(null, "", "/history/4");
  render(<App />);
  expect((await screen.findByTitle("h:443/acme.Users/Get")).textContent).toContain("OK");
  expect(await screen.findByText(/\.proto files were too long to keep/)).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Open in a new tab" }));
  expect(screen.getByLabelText<HTMLSelectElement>("gRPC method").value).toBe("acme.Users/Get");
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe('{"id":"7"}');
});

const ben = { userId: 2, name: "Ben" };
async function openLive(routes: Record<string, Reply> = {}) {
  sessionStorage.setItem("apiforge.token", "t");
  serve({ ...signedIn, "/api/v1/collections": { body: [collection()] }, "/api/v1/requests/20": { body: savedRequest() }, ...routes });
  render(<App />);
  await userEvent.click(await screen.findByText("Get order"));
  await screen.findByText("Version 2");
  const socket = FakeSocket.all.at(-1)!;
  socket.open();
  socket.receive({ type: "ready" });
  return socket;
}

test("people who have the same request open see each other and edit together", async () => {
  const socket = await openLive();
  expect(new URL(socket.url).pathname).toBe("/api/v1/live");
  expect(socket.sent).toEqual([{ type: "hello", token: "t" }, { type: "open", requestId: 20 }]);
  socket.receive({ type: "opened", requestId: 20, version: 2, fields: { method: "PUT" }, people: [{ userId: 1, name: "Asha Rao" }] });
  expect(screen.getByLabelText<HTMLSelectElement>("Method").value).toBe("PUT");
  expect(screen.queryByText(/Also here/)).toBeNull();

  socket.receive({ type: "people", requestId: 20, people: [{ userId: 1, name: "Asha Rao" }, ben] });
  expect(screen.getByText("Also here: Ben")).toBeTruthy();
  socket.receive({ type: "edit", requestId: 20, fields: { url: { url: "https://x.test/new", params: [] } }, by: ben, mine: false });
  expect(screen.getByLabelText<HTMLInputElement>("Request URL").value).toBe("https://x.test/new");
  expect(screen.getByText("Ben changed the URL")).toBeTruthy();

  await userEvent.selectOptions(screen.getByLabelText("Method"), "PATCH");
  await waitFor(() => expect(socket.sent.at(-1)).toEqual({ type: "edit", requestId: 20, fields: { method: "PATCH" } }));

  await userEvent.click(screen.getByRole("button", { name: "Edit on your own" }));
  expect(socket.sent.at(-1)).toEqual({ type: "close", requestId: 20 });
  await userEvent.click(screen.getByRole("button", { name: "Edit together" }));
  expect(socket.sent.at(-1)).toEqual({ type: "open", requestId: 20 });
});

test("a version that someone else saves arrives by itself", async () => {
  const socket = await openLive();
  socket.receive({ type: "opened", requestId: 20, version: 2, fields: {}, people: [] });
  serve({
    ...signedIn, "/api/v1/collections": { body: [collection({ requests: [{ id: 20, folderId: 9, name: "Fetch order", method: "POST", version: 3 }] })] },
    "/api/v1/requests/20": { body: savedRequest({ content: { ...savedContent, method: "POST" }, version: { ...savedRequest().version, number: 3 } }) },
  });
  socket.receive({ type: "saved", requestId: 20, version: 3, by: ben });
  socket.receive({ type: "changed", collectionId: 3 });
  expect(await screen.findByText("Version 3")).toBeTruthy();
  expect(screen.getByLabelText<HTMLSelectElement>("Method").value).toBe("POST");
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  expect(await screen.findByText("Fetch order")).toBeTruthy();
  socket.receive({ type: "changed", collectionId: 99 });
  expect(calls.filter((c) => c.path === "/api/v1/collections")).toHaveLength(1);
});

test("a lost connection comes back, but not after the session ended", async () => {
  const socket = await openLive();
  vi.useFakeTimers();
  try {
    socket.drop();
    await act(() => vi.advanceTimersByTimeAsync(2000));
    const next = FakeSocket.all.at(-1)!;
    expect(next).not.toBe(socket);
    next.open();
    next.receive({ type: "ready" });
    expect(next.sent).toContainEqual({ type: "open", requestId: 20 });
    // Failing again right away, it waits longer.
    next.drop(1012);
    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(FakeSocket.all.at(-1)).toBe(next);
    await act(() => vi.advanceTimersByTimeAsync(1200));
    const { length } = FakeSocket.all;
    const last = FakeSocket.all.at(-1)!;
    expect(last).not.toBe(next);
    last.drop(4401);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(FakeSocket.all).toHaveLength(length);
  } finally {
    vi.useRealTimers();
  }
});

test("a request can be copied as a cURL command", async () => {
  await openEditor({ "/api/v1/environments": { body: [mine] } });
  const user = userEvent.setup();
  await user.selectOptions(await screen.findByLabelText("Personal environment"), "Mine");
  await user.clear(screen.getByLabelText("Request URL"));
  await user.click(screen.getByLabelText("Request URL"));
  await user.paste("https://{{host}}/{{token}}");
  await user.click(screen.getByRole("button", { name: "Copy as cURL" }));
  expect(await screen.findByText("Copied. Fill in {{token}} yourself before you run it.")).toBeTruthy();
  expect(await navigator.clipboard.readText()).toBe("curl --location --globoff 'https://x.test/{{token}}'");

  // Browsers only allow copying on a secure page.
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("no"));
  await user.click(screen.getByRole("button", { name: "Copy as cURL" }));
  expect((await screen.findByLabelText<HTMLTextAreaElement>("cURL command")).value).toContain("curl --location");
  await user.selectOptions(screen.getByLabelText("Method"), "GRPC");
  expect(screen.queryByRole("button", { name: "Copy as cURL" })).toBeNull();
});
