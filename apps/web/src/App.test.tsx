import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";

type Reply = { status?: number; body: unknown } | "never";
let calls: { path: string; authorization: string | null }[];

function serve(routes: Record<string, Reply>) {
  calls = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    calls.push({ path: input, authorization: new Headers(init?.headers).get("authorization") });
    const reply = routes[input];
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
  expect(calls.at(-1)).toEqual({ path: "/api/v1/me", authorization: "Bearer t1" });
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
