export type User = {
  id: number;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  isPlatformAdmin: boolean;
};
export type PublicConfig = { authMode: "dev" } | { authMode: "sso"; ssoLoginUrl: string };

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, token?: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";

  const res = await fetch(`/api/v1${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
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
};
