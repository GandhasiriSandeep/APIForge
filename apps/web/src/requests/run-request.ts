import type { ActiveEnvironments, RunRequest } from "../lib/api";
import type { Param } from "./query";
import type { AuthDraft, BodyDraft, RequestDraft } from "./tabs";

/** What to send for a draft. Params are already part of the URL. */
export function toRunRequest({ method, url, headers, auth, body }: RequestDraft, environments: ActiveEnvironments): RunRequest {
  return { method, url, headers: activeRows(headers), auth: toAuth(auth), body: toBody(body), environments };
}

function activeRows(rows: Param[]) {
  return rows.filter((r) => r.enabled && r.key).map(({ key, value }) => ({ key, value }));
}

export function toAuth(auth: AuthDraft): RunRequest["auth"] {
  switch (auth.type) {
    case "none":
      return { type: "none" };
    case "bearer":
      return { type: "bearer", token: auth.token };
    case "basic":
      return { type: "basic", username: auth.username, password: auth.password };
    case "apikey":
      return auth.key ? { type: "apikey", key: auth.key, value: auth.value, in: auth.in } : { type: "none" };
  }
}

function toBody(body: BodyDraft): RunRequest["body"] {
  switch (body.type) {
    case "none":
      return { type: "none" };
    case "urlencoded":
      return { type: "urlencoded", fields: activeRows(body.fields) };
    default:
      return { type: body.type, content: body.content };
  }
}
