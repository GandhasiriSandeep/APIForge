import type { RequestContent } from "../lib/api";
import { toAuth } from "../requests/run-request";
import { blankDraft, sentBody, type BodyDraft, type RequestDraft } from "../requests/tabs";

/** The parts of a draft that are saved. Text typed for an auth or body type that is not chosen is left out. */
export function toContent(draft: RequestDraft): RequestContent {
  const { method, url, params, headers, auth, grpc } = draft;
  return {
    method,
    url,
    params: method === "GRPC" ? [] : params,
    headers,
    auth: toAuth(auth),
    body: toBodyContent(sentBody(draft)),
    ...(method === "GRPC" && { grpc }),
  };
}

export function toBodyContent({ type, content, fields, form, fileName }: BodyDraft): RequestContent["body"] {
  switch (type) {
    case "none":
      return { type };
    case "urlencoded":
      return { type, fields };
    case "form-data":
      return { type, fields: form.map(({ key, value, enabled, isFile }) => ({ key, value, enabled, isFile })) };
    case "binary":
      return { type, fileName };
    default:
      return { type, content };
  }
}

export function fromContent({ method, url, params, headers, auth, body, grpc }: RequestContent): RequestDraft {
  const blank = blankDraft();
  return {
    method,
    url,
    params,
    headers,
    auth: { ...blank.auth, ...auth },
    body: { ...blank.body, ...(body.type === "form-data" ? { type: body.type, form: body.fields } : body) },
    grpc: grpc ?? blank.grpc,
  };
}

/** Text to compare a draft with, to tell whether it has unsaved changes. */
export const baselineOf = (draft: RequestDraft) => JSON.stringify(toContent(draft));

/** Whether saving would store a password, token or key as typed, rather than as a {{variable}}. */
export function hasTypedCredential({ auth }: RequestDraft) {
  const credential = { none: "", bearer: auth.token, basic: auth.password, apikey: auth.value }[auth.type];
  return credential.replace(/\{\{[^{}]+\}\}/g, "").trim() !== "";
}
