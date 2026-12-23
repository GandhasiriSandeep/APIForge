import type { RunRequest } from "../runs/compose.js";
import { basicCredentials, createMask, REFERENCE } from "../runs/resolve.js";

const SENSITIVE_HEADER = /auth|cookie|token|secret|password|api[-_]?key/i;

/**
 * Empties credentials that were typed out, and keeps those that are only
 * {{variables}}. Returns the same object when there is nothing to remove.
 */
export function withoutCredentials<T extends Pick<RunRequest, "auth" | "headers">>(request: T): { request: T; hide: (text: string) => string } {
  const typed: string[] = [];
  const isTyped = (text: string) => text.replace(REFERENCE, "").trim() !== "";
  const strip = (text: string) => {
    if (!isTyped(text)) return text;
    typed.push(text);
    return "";
  };

  let auth: RunRequest["auth"] = request.auth;
  if (auth.type === "bearer") auth = { ...auth, token: strip(auth.token) };
  else if (auth.type === "apikey") auth = { ...auth, value: strip(auth.value) };
  else if (auth.type === "basic") {
    if (isTyped(auth.password)) typed.push(basicCredentials(auth.username, auth.password));
    auth = { ...auth, password: strip(auth.password) };
  }

  const headers = request.headers.map((h) => {
    // "Bearer {{token}}" gives nothing away.
    if (!SENSITIVE_HEADER.test(h.key) || !isTyped(h.value.replace(/^\s*(bearer|basic|token)\s/i, ""))) return h;
    typed.push(h.value, h.value.replace(/^\s*\S+\s+/, ""));
    return { ...h, value: "" };
  });

  return typed.length ? { request: { ...request, auth, headers }, hide: createMask(typed) } : { request, hide: (text) => text };
}
