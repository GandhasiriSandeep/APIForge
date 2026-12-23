import { ApiError } from "../errors.js";
import type { RunRequest } from "./compose.js";

export type Variable = { key: string; value: string; isSecret: boolean; environmentId: number };

export const REFERENCE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const MASK = "••••••••";

/**
 * Replaces every {{variable}} in a request. A variable without a value is an
 * error, except in the body, where double braces may be the user's own text.
 */
export function resolveVariables(request: RunRequest, variables: Map<string, Variable>) {
  const missing = new Set<string>();
  const used = new Map<string, { variable: Variable; value: string }>();

  function fill(text: string, onMissing: "report" | "keep", path: string[] = []): string {
    return text.replace(REFERENCE, (reference, key: string) => {
      const variable = variables.get(key);
      if (!variable) {
        if (onMissing === "report") missing.add(key);
        return reference;
      }
      if (path.includes(key)) throw new ApiError(400, "circular_variable", `The variable "${key}" refers to itself`);
      const value = fill(variable.value, onMissing, [...path, key]);
      used.set(key, { variable, value });
      return value;
    });
  }
  const strict = (text: string) => fill(text, "report");
  const lenient = (text: string) => fill(text, "keep");
  const pairs = (list: { key: string; value: string }[], how: (text: string) => string) =>
    list.map(({ key, value }) => ({ key: how(key), value: how(value) }));

  const resolved: RunRequest = {
    ...request,
    url: strict(request.url),
    headers: pairs(request.headers, strict),
    auth: resolveAuth(request.auth, strict),
    body: resolveBody(request.body, lenient, pairs),
  };
  if (missing.size) {
    throw new ApiError(400, "unresolved_variables", `These variables have no value in the active environments: ${[...missing].join(", ")}.`);
  }

  const all = [...used.values()];
  const secrets = all.filter((u) => u.variable.isSecret);
  const values = secrets.map((s) => s.value);
  // Basic auth sends the password in a form that does not contain it as typed.
  if (resolved.auth.type === "basic") {
    const { username, password } = resolved.auth;
    if (values.some((v) => v && `${username}:${password}`.includes(v))) values.push(basicCredentials(username, password));
  }
  return {
    request: resolved,
    usedSecrets: secrets.map((s) => s.variable),
    /** Every variable the request used, with its final value. Secret ones are included. */
    usedVariables: all.map(({ variable, value }) => ({ key: variable.key, value, isSecret: variable.isSecret })),
    mask: createMask(values),
  };
}

function resolveAuth(auth: RunRequest["auth"], fill: (text: string) => string): RunRequest["auth"] {
  switch (auth.type) {
    case "none":
      return auth;
    case "bearer":
      return { ...auth, token: fill(auth.token) };
    case "basic":
      return { ...auth, username: fill(auth.username), password: fill(auth.password) };
    case "apikey":
      return { ...auth, key: fill(auth.key), value: fill(auth.value) };
  }
}

function resolveBody(
  body: RunRequest["body"],
  fill: (text: string) => string,
  pairs: (list: { key: string; value: string }[], how: (text: string) => string) => { key: string; value: string }[],
): RunRequest["body"] {
  switch (body.type) {
    case "none":
    case "binary":
      return body;
    case "form-data":
      return { ...body, fields: body.fields.map((f) => ("file" in f ? { ...f, key: fill(f.key) } : { key: fill(f.key), value: fill(f.value) })) };
    case "urlencoded":
      return { ...body, fields: pairs(body.fields, fill) };
    default:
      return { ...body, content: fill(body.content) };
  }
}

export const basicCredentials = (username: string, password: string) => Buffer.from(`${username}:${password}`).toString("base64");

/** Hides secret values in text, as typed and as they look inside a URL, a form or JSON. */
export function createMask(values: string[]) {
  const forms = values.flatMap((v) => [v, encodeURIComponent(v), encodeURI(v), new URLSearchParams([["", v]]).toString().slice(1), JSON.stringify(v).slice(1, -1)]).filter(Boolean);
  // Longest first, so that no part of a longer form is left behind.
  forms.sort((a, b) => b.length - a.length);
  return (text: string) => forms.reduce((masked, form) => masked.replaceAll(form, MASK), text);
}
