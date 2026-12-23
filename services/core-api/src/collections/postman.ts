import { z } from "zod";
import { ApiError } from "../errors.js";
import { MAX_FOLDER_DEPTH } from "./limits.js";
import { createWarnings, MAX_ITEMS, nameOf, tooLarge, type ImportedCollection, type ImportedFolder } from "./imported.js";
import { requestContent, type RequestContent } from "./content.js";

const FOLDER_WARNING = `Folders nested more than ${MAX_FOLDER_DEPTH} levels deep were merged into the level above`;

// Real files are loose about types: values may be null or numbers, and lists
// may be missing. These schemas read what is there and default the rest.
const text = z.unknown().optional().transform((v) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)));
const list = <T extends z.ZodType>(item: T) => z.array(item).nullish().transform((v) => v ?? []).catch([]);
const entry = z.object({ key: text, value: text, disabled: z.boolean().nullish().catch(false), type: z.string().nullish().catch(null) });
type Entry = z.infer<typeof entry>;

const auth = z.looseObject({ type: z.string() }).nullish().catch(null);
type Auth = z.infer<typeof auth>;

const urlParts = z.object({
  raw: z.string().nullish(),
  protocol: z.string().nullish(),
  host: z.union([z.string(), z.array(text)]).nullish(),
  port: text,
  path: z.union([z.string(), z.array(z.union([z.string(), z.object({ value: text }).transform((p) => p.value)]))]).nullish(),
  query: z.array(entry).nullish(),
  variable: list(entry),
});
const body = z.object({
  mode: z.string().nullish(),
  disabled: z.boolean().nullish(),
  raw: text,
  urlencoded: list(entry),
  formdata: list(entry.extend({ src: z.unknown().optional(), contentType: text })),
  file: z.object({ src: z.unknown().optional() }).nullish().catch(null),
  graphql: z.object({ query: text, variables: text }).nullish().catch(null),
  options: z.object({ raw: z.object({ language: z.string().nullish() }).nullish() }).nullish().catch(null),
});
const request = z.object({
  method: z.string().nullish(),
  url: z.union([z.string(), urlParts]).nullish(),
  header: z.union([z.string(), z.array(entry)]).nullish().catch(null),
  auth,
  body: body.nullish().catch(null),
});
const script = z.object({ script: z.object({ exec: z.union([z.string(), z.array(z.string())]).nullish() }).nullish() });
const item = z.object({
  name: text,
  item: z.array(z.unknown()).nullish(),
  request: z.union([z.string().transform((url) => request.parse({ url })), request]).nullish(),
  auth,
  event: list(script),
});
const collection = z.object({
  info: z.object({
    name: text,
    schema: z.string(),
    description: z.union([z.string(), z.object({ content: text }).transform((d) => d.content)]).nullish().catch(null),
  }),
  item: z.array(z.unknown()),
  auth,
  event: list(script),
  variable: list(entry),
});

/** Reads a collection exported from Postman in format v2.0 or v2.1. */
export function parsePostman(json: unknown): ImportedCollection {
  const file = readFile(json);
  const { warn, warnings } = createWarnings();

  let count = 0;
  function readItems(items: unknown[], inherited: Auth, depth: number, into: Omit<ImportedFolder, "name">) {
    for (const raw of items) {
      if (++count > MAX_ITEMS) throw tooLarge();
      const parsed = item.safeParse(raw);
      const name = nameOf((raw as { name?: unknown } | null)?.name);
      if (!parsed.success) {
        warn("Not imported, because it is not a valid request", name);
        continue;
      }
      const found = parsed.data;
      if (hasScript(found.event)) warn("Pre-request and test scripts were left out", name);

      if (found.item) {
        const parentAuth = found.auth ?? inherited;
        if (depth === MAX_FOLDER_DEPTH) {
          warn(FOLDER_WARNING);
          readItems(found.item, parentAuth, depth, into);
        } else {
          const folder: ImportedFolder = { name, folders: [], requests: [] };
          into.folders.push(folder);
          readItems(found.item, parentAuth, depth + 1, folder);
        }
      } else if (found.request) {
        const content = readRequest(found.request, inherited, (message) => warn(message, name));
        if (content) into.requests.push({ name, content });
      }
    }
  }

  const root: Omit<ImportedFolder, "name"> = { folders: [], requests: [] };
  if (hasScript(file.event)) warn("Scripts on the collection itself were left out");
  readItems(file.item, file.auth, 0, root);
  const variables = readVariables(file.variable, warn);

  return {
    name: nameOf(file.info.name),
    description: file.info.description || null,
    ...root,
    variables,
    warnings: warnings(),
  };
}

function readFile(json: unknown) {
  const bad = (message: string) => new ApiError(400, "invalid_file", message);
  if (typeof json === "object" && json !== null) {
    if ("_postman_variable_scope" in json) throw bad("This is a Postman environment. Export the collection instead.");
    const schema = (json as { info?: { schema?: unknown } | null }).info?.schema;
    if (typeof schema === "string" && !/collection\/v2\./.test(schema)) {
      throw bad("This collection is in a format that cannot be read. In Postman, export it as Collection v2.1.");
    }
  }
  const parsed = collection.safeParse(json);
  if (!parsed.success) throw bad("This is not a Postman collection. In Postman, choose Export and then Collection v2.1.");
  return parsed.data;
}

const toRow = ({ key, value, disabled }: Entry) => ({ key, value, enabled: !disabled });

function hasScript(events: z.infer<typeof script>[]) {
  return events.some((e) => [e.script?.exec ?? []].flat().join("").trim() !== "");
}

function readRequest(source: z.infer<typeof request>, inherited: Auth, warn: (message: string) => void): RequestContent | null {
  const method = (source.method || "GET").toUpperCase();
  const headers =
    typeof source.header === "string"
      ? source.header.split(/\r?\n/).filter((l) => l.includes(":")).map((l) => {
          const colon = l.indexOf(":");
          return { key: l.slice(0, colon).trim(), value: l.slice(colon + 1).trim(), enabled: true };
        })
      : (source.header ?? []).map(toRow);

  const parsed = requestContent.safeParse({
    method,
    ...readUrl(source.url),
    headers,
    auth: readAuth(source.auth ?? inherited, warn),
    body: readBody(source.body, headers, warn),
  });
  if (!parsed.success) {
    const badMethod = parsed.error.issues.some((i) => i.path[0] === "method");
    warn(badMethod ? `Not imported, because the method ${method} is not supported` : "Not imported, because it is not a valid request");
    return null;
  }
  if (JSON.stringify(parsed.data).includes("{{$")) warn("Postman’s generated values, such as {{$guid}}, do not exist here. Replace them before sending");
  return parsed.data;
}

function readUrl(source: z.infer<typeof request>["url"]) {
  if (!source || typeof source === "string") {
    const url = source ?? "";
    return { url, params: queryRows(url) };
  }

  let raw = source.raw ?? "";
  if (!raw) {
    const host = [source.host ?? []].flat().join(".");
    const path = [source.path ?? []].flat().join("/").replace(/^\//, "");
    raw = `${source.protocol ? `${source.protocol}://` : ""}${host}${source.port ? `:${source.port}` : ""}${path && `/${path}`}`;
  }

  const [, base = "", hash = ""] = /^([^?#]*)(?:\?[^#]*)?(#.*)?$/s.exec(raw) ?? [];
  const values = new Map(source.variable.map((v) => [v.key, v.value]));
  // "/:id" is a path variable. A port, as in "host:8080", has no slash before it.
  const url = base.replace(/\/:([^/]+)/g, (_match, key: string) => `/${values.get(key) || `{{${key}}}`}`);
  const params = source.query ? source.query.map(toRow) : queryRows(raw);
  const query = params
    .filter((p) => p.enabled && (p.key || p.value))
    .map((p) => (p.value ? `${p.key}=${p.value}` : p.key))
    .join("&");
  return { url: url + (query && `?${query}`) + hash, params };
}

function queryRows(url: string) {
  const query = /\?([^#]*)/.exec(url)?.[1];
  if (!query) return [];
  return query.split("&").map((pair) => {
    const [key = "", ...value] = pair.split("=");
    return { key, value: value.join("="), enabled: true };
  });
}

function readAuth(source: Auth, warn: (message: string) => void): RequestContent["auth"] {
  if (!source || source.type === "noauth") return { type: "none" };
  // v2.1 has a list of { key, value }, v2.0 an object.
  const details = source[source.type];
  const values: Record<string, unknown> = Array.isArray(details)
    ? Object.fromEntries(list(entry).parse(details).map((e) => [e.key, e.value]))
    : ((details as Record<string, unknown> | undefined) ?? {});
  const get = (key: string) => text.parse(values[key]);
  const typed = (credential: string) => {
    if (credential.replace(/\{\{[^{}]+\}\}/g, "").trim()) warn("These contain credentials that everyone who can open the collection can see. Move them to secret variables");
    return credential;
  };

  switch (source.type) {
    case "bearer":
      return { type: "bearer", token: typed(get("token")) };
    case "basic":
      return { type: "basic", username: get("username"), password: typed(get("password")) };
    case "apikey":
      if (!get("key")) return { type: "none" };
      return { type: "apikey", key: get("key"), value: typed(get("value")), in: get("in") === "query" ? "query" : "header" };
    default:
      warn(`Auth of type ${source.type} is not supported yet, so these have no auth`);
      return { type: "none" };
  }
}

const CONTENT_TYPES: Record<string, string> = { xml: "application/xml", html: "text/html", javascript: "application/javascript" };

function readBody(
  source: z.infer<typeof body> | null | undefined,
  headers: { key: string; value: string; enabled: boolean }[],
  warn: (message: string) => void,
): RequestContent["body"] {
  if (!source?.mode || source.disabled) return { type: "none" };
  const typedHeader = headers.find((h) => h.enabled && h.key.toLowerCase() === "content-type");

  switch (source.mode) {
    case "raw": {
      if (!source.raw) return { type: "none" };
      const language = source.options?.raw?.language ?? "";
      if (language === "json" || typedHeader?.value.includes("json")) return { type: "json", content: source.raw };
      // Postman derives this header from the language; here it has to be written out.
      const contentType = CONTENT_TYPES[language];
      if (contentType && !typedHeader) headers.push({ key: "Content-Type", value: contentType, enabled: true });
      return { type: "raw", content: source.raw };
    }
    case "urlencoded":
      return { type: "urlencoded", fields: source.urlencoded.map(toRow) };
    case "graphql": {
      const { query = "", variables = "" } = source.graphql ?? {};
      return { type: "json", content: JSON.stringify({ query, variables: parseJson(variables) ?? {} }, null, 2) };
    }
    case "formdata": {
      if (source.formdata.some((f) => f.contentType)) warn("The content type of single form-data fields was left out");
      const fields = source.formdata.flatMap((f) => {
        if (f.type !== "file") return [{ ...toRow(f), isFile: false }];
        return fileNames(f.src).map((value) => ({ ...toRow(f), value, isFile: true }));
      });
      if (fields.some((f) => f.isFile)) warn(CHOOSE_FILES);
      return { type: "form-data", fields };
    }
    case "file":
      warn(CHOOSE_FILES);
      return { type: "binary", fileName: fileNames(source.file?.src)[0]! };
    default:
      warn(`A ${source.mode} body is not supported yet, so these have no body`);
      return { type: "none" };
  }
}

const CHOOSE_FILES = "Choose the files for these again before you send, because an export only has their names";

/** At least one name, which is empty when no file was chosen. */
function fileNames(src: unknown): string[] {
  const paths = [src].flat().filter((p) => typeof p === "string");
  return paths.length ? paths.map((p) => p.split(/[/\\]/).at(-1)!) : [""];
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function readVariables(source: Entry[], warn: (message: string) => void) {
  const variables = new Map<string, ImportedCollection["variables"][number]>();
  for (const { key, value, disabled, type } of source) {
    if (disabled || !key) continue;
    if (!/^[\w.-]{1,255}$/.test(key) || value.length > 10_000) warn(`The variable "${key.slice(0, 50)}" was left out, because its name or length is not allowed here`);
    else variables.set(key, { key, value, isSecret: type === "secret" });
  }
  return [...variables.values()];
}
