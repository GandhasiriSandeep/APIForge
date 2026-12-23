import type { ActiveEnvironments, HistoryDetails, RunRequest } from "../lib/api";
import { readParams, type Param } from "./query";
import { blankDraft, type AuthDraft, type BodyDraft, type RequestDraft } from "./tabs";

/** What to send for a draft. Params are already part of the URL. */
export function toRunRequest({ method, url, headers, auth, body }: RequestDraft, environments: ActiveEnvironments): RunRequest {
  return { method, url, headers: activeRows(headers), auth: toAuth(auth), body: toBody(body), environments };
}

/** The reverse: a draft that sends a past request again. */
export function fromRunRequest({ method, url, headers, auth, body }: HistoryDetails["request"]): RequestDraft {
  const blank = blankDraft();
  const rows = (pairs: { key: string; value: string }[]) => pairs.map((p) => ({ ...p, enabled: true }));
  return {
    method,
    url,
    params: readParams(url, []),
    headers: rows(headers),
    auth: { ...blank.auth, ...auth },
    body: { ...blank.body, ...(body.type === "urlencoded" ? { type: body.type, fields: rows(body.fields) } : body) },
  };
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
