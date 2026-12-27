import { activeRows, toAuth } from "./run-request";
import type { RequestDraft } from "./tabs";

type Variables = Map<string, { value: string | null }>;

const REFERENCE = /\{\{\s*([^{}]+?)\s*\}\}/g;

/**
 * Writes a request as a cURL command for a Unix shell, with what APIForge would
 * send. `left` names the variables that are still in it: the browser does not
 * know the value of secret ones.
 */
export function toCurl(draft: RequestDraft, variables: Variables): { command: string; left: string[] } {
  const left = new Set<string>();
  const fill = (text: string, path: string[] = []): string =>
    text.replace(REFERENCE, (reference, key: string) => {
      const value = variables.get(key)?.value ?? null;
      if (value === null || path.includes(key)) {
        left.add(key);
        return reference;
      }
      return fill(value, [...path, key]);
    });

  const { body } = draft;
  let url = fill(draft.url.trim());
  // curl would read a name that starts with @ as a file of headers.
  const headers = activeRows(draft.headers).map((h) => ({ key: fill(h.key), value: fill(h.value) })).filter((h) => !h.key.startsWith("@"));
  const has = (key: string) => headers.some((h) => h.key.toLowerCase() === key.toLowerCase());
  // Typed headers win, as they do when APIForge sends the request.
  const addDefault = (key: string, value: string) => {
    if (!has(key)) headers.push({ key, value });
  };

  const options: string[] = [];
  const auth = toAuth(draft.auth);
  if (auth.type === "bearer") addDefault("Authorization", `Bearer ${fill(auth.token)}`);
  else if (auth.type === "basic" && !has("authorization")) options.push(`--user ${quote(`${fill(auth.username)}:${fill(auth.password)}`)}`);
  else if (auth.type === "apikey") {
    const [key, value] = [fill(auth.key), fill(auth.value)];
    if (auth.in === "header") addDefault(key, value);
    else url = addQuery(url, `${encode(key)}=${encode(value)}`);
  }

  switch (body.type) {
    case "json":
    case "raw":
      addDefault("Content-Type", body.type === "json" ? "application/json" : "text/plain");
      options.push(`--data-raw ${quote(fill(body.content))}`);
      break;
    case "urlencoded": {
      // curl encodes the value itself, also of variables that are filled in later.
      const fields = activeRows(body.fields).map((f) => `--data-urlencode ${quote(`${encode(fill(f.key))}=${fill(f.value)}`)}`);
      options.push(...(fields.length ? fields : ["--data-raw ''"]));
      break;
    }
    case "form-data": {
      // Only curl knows the boundary.
      const typed = headers.findIndex((h) => h.key.toLowerCase() === "content-type" && /^multipart\/form-data/i.test(h.value.trim()));
      if (typed >= 0) headers.splice(typed, 1);
      for (const f of body.form) {
        if (!f.enabled || !f.key) continue;
        if (f.isFile) options.push(`--form ${quote(`${fill(f.key)}=@"${baseName(f.value).replace(/["\\]/g, "\\$&")}"`)}`);
        else options.push(`--form-string ${quote(`${fill(f.key)}=${fill(f.value)}`)}`);
      }
      break;
    }
    case "binary":
      addDefault("Content-Type", body.file?.type || "application/octet-stream");
      options.push(`--data-binary ${quote(`@${baseName(body.fileName)}`)}`);
      break;
  }

  const hasBody = body.type !== "none";
  const method = draft.method === (hasBody ? "POST" : "GET") ? "" : draft.method === "HEAD" && !hasBody ? " --head" : ` --request ${draft.method}`;
  url = url.replace(/\s/g, "%20");
  // Without --globoff, curl reads brackets as a list or range of URLs.
  const start = `curl --location${/[[\]{}]/.test(url) ? " --globoff" : ""}${method} ${url.startsWith("-") ? "--url " : ""}${quote(url)}`;
  // "Name;" is how curl sends a header without a value.
  const headerOptions = headers.map(({ key, value }) => `--header ${quote((value.trim() ? `${key}: ${value}` : `${key};`).replace(/[\r\n]+/g, " "))}`);
  return { command: [start, ...headerOptions, ...options].join(" \\\n  "), left: [...left] };
}

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

/** Only the name, so that a request from someone else cannot point to a file elsewhere on this computer. */
const baseName = (path: string) => path.split(/[/\\]/).at(-1) || "file";

/** Encodes text for a URL or form, and leaves {{variables}} readable. */
const encode = (text: string) => text.replace(/\{\{[^{}]+\}\}|(?:(?!\{\{[^{}]+\}\})[\s\S])+/g, (part) => (/^\{\{[^{}]+\}\}$/.test(part) ? part : encodeURIComponent(part)));

function addQuery(url: string, query: string) {
  const [base = "", ...fragment] = url.split("#");
  return [`${base}${base.includes("?") ? "&" : "?"}${query}`, ...fragment].join("#");
}
