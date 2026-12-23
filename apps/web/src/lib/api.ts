export type User = {
  id: number;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  isPlatformAdmin: boolean;
};
export type PublicConfig = { authMode: "dev" } | { authMode: "sso"; ssoLoginUrl: string };

type Pair = { key: string; value: string };
export type RunRequest = {
  method: string;
  url: string;
  headers: Pair[];
  auth:
    | { type: "none" }
    | { type: "bearer"; token: string }
    | { type: "basic"; username: string; password: string }
    | { type: "apikey"; key: string; value: string; in: "header" | "query" };
  body: { type: "none" } | { type: "json" | "raw"; content: string } | { type: "urlencoded"; fields: Pair[] };
};
export type RunResponse = {
  outcome: "response";
  status: number;
  statusText: string;
  headers: Pair[];
  body: { encoding: "utf8" | "base64"; data: string };
  truncated: boolean;
  sizeBytes: number;
  timeMs: number;
  url: string;
  redirects: number;
};
export type RunResult = RunResponse | { outcome: "error"; code: string; message: string; timeMs: number };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, token?: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";

  const res = await fetch(`/api/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  // A proxy in front of the API may answer with something other than JSON.
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.message ?? `The server answered with ${res.status}`);
  return data as T;
}

export const api = {
  config: () => call<PublicConfig>("/config"),
  me: (token: string) => call<User>("/me", token),
  devToken: (email: string) => call<{ token: string }>("/dev/token", undefined, { email }),
  run: (token: string, request: RunRequest, signal: AbortSignal) => call<RunResult>("/runs", token, request, signal),
};
