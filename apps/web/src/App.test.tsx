import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "./App";

type Reply = { status?: number; body: unknown };
let calls: { path: string; authorization: string | null }[];

function serve(routes: Record<string, Reply>) {
  calls = [];
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    calls.push({ path: input, authorization: new Headers(init?.headers).get("authorization") });
    const reply = routes[input];
    if (!reply) throw new Error(`Unexpected request to ${input}`);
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
