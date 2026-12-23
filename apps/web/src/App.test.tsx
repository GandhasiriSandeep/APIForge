import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";

type Reply = { status?: number; body: unknown } | "never";
let calls: { path: string; authorization: string | null; body?: any }[];

function serve(routes: Record<string, Reply>) {
  calls = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const authorization = new Headers(init?.headers).get("authorization");
    calls.push({ path: input, authorization, ...(init?.body ? { body: JSON.parse(init.body as string) } : {}) });
    const reply = routes[`${init?.method} ${input}`] ?? routes[input] ?? (input === "/api/v1/environments" || input === "/api/v1/teams" ? { body: [] } : undefined);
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

beforeEach(() => {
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
const teamRoutes = (role: string) => ({ "/api/v1/teams": { body: [{ id: 7, name: "Payments", role }] }, "/api/v1/teams/7": { body: team(role) } });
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
