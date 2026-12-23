import type { RequestContent } from "../lib/api";
import { toAuth } from "../requests/run-request";
import { blankDraft, type RequestDraft } from "../requests/tabs";

/** The parts of a draft that are saved. Text typed for an auth or body type that is not chosen is left out. */
export function toContent({ method, url, params, headers, auth, body }: RequestDraft): RequestContent {
  return {
    method,
    url,
    params,
    headers,
    auth: toAuth(auth),
    body:
      body.type === "none"
        ? { type: "none" }
        : body.type === "urlencoded"
          ? { type: "urlencoded", fields: body.fields }
          : { type: body.type, content: body.content },
  };
}

export function fromContent({ method, url, params, headers, auth, body }: RequestContent): RequestDraft {
  const blank = blankDraft();
  return { method, url, params, headers, auth: { ...blank.auth, ...auth }, body: { ...blank.body, ...body } };
}

/** Text to compare a draft with, to tell whether it has unsaved changes. */
export const baselineOf = (draft: RequestDraft) => JSON.stringify(toContent(draft));

/** Whether saving would store a password, token or key as typed, rather than as a {{variable}}. */
export function hasTypedCredential({ auth }: RequestDraft) {
  const credential = { none: "", bearer: auth.token, basic: auth.password, apikey: auth.value }[auth.type];
  return credential.replace(/\{\{[^{}]+\}\}/g, "").trim() !== "";
}
