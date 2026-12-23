import { withoutCredentials } from "../history/credentials.js";
import { REFERENCE } from "../runs/resolve.js";
import type { RequestContent } from "./content.js";
import { createWarnings, type ImportedFolder } from "./imported.js";
import type { Json } from "./openapi.js";

type Row = { key: string; value: string; enabled: boolean; isFile?: boolean };
type Exportable = Omit<ImportedFolder, "name"> & { name: string; description: string | null };
type PathItem = { path: string; names: string[]; operations: Json };

const FORM = "application/x-www-form-urlencoded";

/** Describes a collection as OpenAPI 3.0. Typed credentials stay out, because the format describes auth without them. */
export function toOpenApi({ name, description, ...root }: Exportable) {
  const { warn, warnings } = createWarnings();
  const items = new Map<string, PathItem>();
  const serverOf = new Map<Json, string>();
  const operationIds = createNames();
  const { schemes, securityFor } = createSecurity();

  for (const { name: requestName, content, tag } of flatten(root)) {
    const { method, url } = content;
    if (method === "GRPC") {
      warn("Left out, because OpenAPI does not describe gRPC", requestName);
      continue;
    }
    if (!url.trim()) {
      warn("Left out, because there is no URL", requestName);
      continue;
    }
    const { server, path } = splitUrl(url.trim());
    const template = toTemplate(path);
    // OpenAPI sees paths as equal when only the names of their parameters differ.
    const item = items.get(template.shape) ?? { path: template.path, names: template.names, operations: {} };
    const key = method.toLowerCase();
    if (item.operations[key]) {
      warn("Left out, because OpenAPI can describe a path and method only once", requestName);
      continue;
    }
    items.set(template.shape, item);

    const hasBody = content.body.type !== "none";
    const allowsBody = method !== "GET" && method !== "HEAD";
    if (hasBody && !allowsBody) warn("Their body was left out, because OpenAPI does not allow one with GET or HEAD", requestName);

    const operation = compact({
      summary: requestName,
      operationId: operationIds(camelCase(requestName) || key, ""),
      tags: tag ? [tag] : undefined,
      parameters: listOrNothing([
        ...item.names.map((n) => ({ name: n, in: "path", required: true, schema: { type: "string" } })),
        ...parameters("query", content.params.map((p) => ({ ...p, key: decodeQuery(p.key), value: decodeQuery(p.value) }))),
        ...parameters("header", describedHeaders(content)),
      ]),
      requestBody: hasBody && allowsBody ? { required: true, content: mediaTypes(content) } : undefined,
      security: securityFor(content),
      responses: { default: { description: "Not described yet" } },
    });
    item.operations[key] = operation;
    serverOf.set(operation, server);
  }

  const main = mostCommon([...serverOf.values()].filter(Boolean));
  for (const [operation, server] of serverOf) {
    if (server && server !== main) operation.servers = [describeServer(server)];
  }

  const tags = new Set([...serverOf.keys()].flatMap((operation) => (operation.tags as string[] | undefined) ?? []));
  const file = compact({
    openapi: "3.0.3",
    info: compact({ title: name, description: description ?? undefined, version: "1.0.0" }),
    servers: main ? [describeServer(main)] : undefined,
    tags: listOrNothing([...tags].map((t) => ({ name: t }))),
    paths: Object.fromEntries([...items.values()].map((i) => [i.path, i.operations])),
    components: schemes.size ? { securitySchemes: Object.fromEntries(schemes) } : undefined,
  });
  return { file, warnings: warnings() };
}

/** Every request with the path of its folder, which becomes its tag. */
function flatten({ folders, requests }: Omit<ImportedFolder, "name">, parents: string[] = []): (ImportedFolder["requests"][number] & { tag: string })[] {
  return [
    ...requests.map((r) => ({ ...r, tag: parents.join(" / ") })),
    ...folders.flatMap((f) => flatten(f, [...parents, f.name])),
  ];
}

function splitUrl(url: string) {
  const address = url.replace(/[?#].*$/s, "");
  const [, server = "", path = ""] = /^((?:[a-z][a-z0-9+.-]*:\/\/)?(?:\{\{[^{}]*\}\}|[^/])*)(.*)$/is.exec(address)!;
  // Without a scheme, requests are sent with http.
  const isComplete = !server || server.startsWith("{{") || /^[a-z][a-z0-9+.-]*:\/\//i.test(server);
  return { server: isComplete ? server : `http://${server}`, path: path || "/" };
}

/** Turns each {{variable}} into a {parameter}. */
function toTemplate(text: string) {
  const names: string[] = [];
  const unique = createNames();
  const parts = text.split(REFERENCE).map((part, i) => {
    if (i % 2 === 0) return { path: part.replaceAll("{", "%7B").replaceAll("}", "%7D"), shape: part };
    const name = unique(identifier(part));
    names.push(name);
    return { path: `{${name}}`, shape: "{}" };
  });
  return { path: parts.map((p) => p.path).join(""), shape: parts.map((p) => p.shape).join(""), names };
}

function describeServer(server: string): Json {
  const { path: url, names } = toTemplate(server);
  // The value depends on the environment, which is not part of a collection.
  return compact({ url, variables: names.length ? Object.fromEntries(names.map((n) => [n, { default: "" }])) : undefined });
}

/** OpenAPI ignores these three as parameters, because it describes them elsewhere. */
function describedHeaders(content: RequestContent) {
  return withoutCredentials(content).request.headers.filter((h) => !/^(accept|content-type|authorization)$/i.test(h.key));
}

function parameters(place: "query" | "header", rows: Row[]) {
  return grouped(rows, (key) => (place === "header" ? key.toLowerCase() : key)).map(({ name, enabled, schema, example }) =>
    compact({ name, in: place, required: enabled || undefined, schema, example }),
  );
}

/** One entry per name. A name that is sent several times becomes a list. */
function grouped(rows: Row[], identity = (key: string) => key) {
  return [...Map.groupBy(rows.filter((r) => r.key), (r) => identity(r.key)).values()].map((same) => {
    const enabled = same.filter((r) => r.enabled);
    const shown = enabled.length ? enabled : same;
    const first = shown[0]!;
    const isList = shown.length > 1;
    const item: Json = first.isFile ? { type: "string", format: "binary" } : { type: "string" };
    const example = isList ? shown.map((r) => r.value) : first.value || undefined;
    return { name: first.key, enabled: enabled.length > 0, schema: isList ? { type: "array", items: item } : item, example: first.isFile ? undefined : example };
  });
}

function mediaTypes({ headers, body }: RequestContent): Json {
  const typed = headers.find((h) => h.enabled && h.key.toLowerCase() === "content-type")?.value.trim();
  const type = (fallback: string) => (typed && !typed.includes("{{") ? typed : fallback);
  switch (body.type) {
    case "none":
      return {};
    case "json":
      return { [type("application/json")]: jsonExample(body.content) };
    case "raw":
      return { [type("text/plain")]: /[/+]json\s*(;|$)/i.test(type("")) ? jsonExample(body.content) : { schema: { type: "string" }, example: body.content } };
    case "urlencoded":
      return { [FORM]: formSchema(body.fields) };
    case "form-data":
      return { "multipart/form-data": formSchema(body.fields) };
    case "binary":
      return { [type("application/octet-stream")]: { schema: { type: "string", format: "binary" } } };
  }
}

function formSchema(rows: Row[]) {
  const fields = grouped(rows);
  return {
    schema: compact({
      type: "object",
      properties: Object.fromEntries(fields.map((f) => [f.name, compact({ ...f.schema, example: f.example })])),
      required: listOrNothing(fields.filter((f) => f.enabled).map((f) => f.name)),
    }),
  };
}

function jsonExample(text: string): Json {
  if (!text.trim()) return { schema: {} };
  try {
    // A variable outside of quotes, such as {"id": {{id}}}, is not JSON until it is filled in.
    const example: unknown = JSON.parse(text.replace(/"(?:\\.|[^"\\])*"|\{\{[^{}]+\}\}/g, (m) => (m.startsWith('"') ? m : JSON.stringify(m))));
    return { schema: schemaOf(example), example };
  } catch {
    return { schema: {}, example: text };
  }
}

function schemaOf(value: unknown): Json {
  if (value === null) return {};
  if (Array.isArray(value)) return { type: "array", items: value.length ? schemaOf(value[0]) : {} };
  if (typeof value === "object") return { type: "object", properties: Object.fromEntries(Object.entries(value).map(([key, v]) => [key, schemaOf(v)])) };
  if (typeof value === "number") return { type: Number.isInteger(value) ? "integer" : "number" };
  return { type: typeof value };
}

/** Collects the kinds of auth in use. A scheme is named after its variable, which an import turns back into that variable. */
function createSecurity() {
  const schemes = new Map<string, Json>();

  function add(name: string, scheme: Json) {
    const base = identifier(name);
    for (let n = 1; ; n++) {
      const key = n === 1 ? base : `${base}_${n}`;
      const known = schemes.get(key);
      if (known && JSON.stringify(known) !== JSON.stringify(scheme)) continue;
      schemes.set(key, scheme);
      return [{ [key]: [] }];
    }
  }
  const bearer = (token: string) => add(variableIn(token) ?? "bearerAuth", { type: "http", scheme: "bearer" });
  const basic = (name = "basicAuth") => add(name, { type: "http", scheme: "basic" });

  function securityFor({ auth, headers }: RequestContent) {
    // A typed header wins over Auth when the request is sent.
    const typed = headers.find((h) => h.enabled && h.key.toLowerCase() === "authorization");
    if (typed && !(auth.type === "apikey" && auth.in === "query")) {
      const [, kind = "", credentials = ""] = /^\s*(bearer|basic)\s+(.*)$/is.exec(typed.value) ?? [];
      if (kind.toLowerCase() === "bearer") return bearer(credentials);
      if (kind) return basic();
      return add("Authorization", { type: "apiKey", in: "header", name: "Authorization" });
    }
    switch (auth.type) {
      case "none":
        return undefined;
      case "bearer":
        return bearer(auth.token);
      case "basic": {
        const [user, password] = [variableIn(auth.username), variableIn(auth.password)];
        const name = user?.replace(/_username$/, "");
        return basic(name && user === `${name}_username` && password === `${name}_password` ? name : undefined);
      }
      case "apikey":
        return add(variableIn(auth.value) ?? auth.key, { type: "apiKey", in: auth.in, name: auth.key });
    }
  }
  return { schemes, securityFor };
}

/** The name of the variable, if the text is one and nothing else. */
const variableIn = (text: string) => /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/.exec(text)?.[1];

const identifier = (text: string) => text.replace(/[^\w.-]/g, "_");

/** Gives each name once, and adds a number to those asked for again. */
function createNames() {
  const taken = new Set<string>();
  return (wanted: string, separator = "_") => {
    let name = wanted;
    for (let n = 2; taken.has(name); n++) name = `${wanted}${separator}${n}`;
    taken.add(name);
    return name;
  };
}

function camelCase(text: string) {
  const words = text.match(/[a-z0-9]+/gi) ?? [];
  return words.map((w, i) => (i ? w[0]!.toUpperCase() : w[0]!.toLowerCase()) + w.slice(1)).join("");
}

function mostCommon(values: string[]) {
  const counts = [...Map.groupBy(values, (v) => v)].map(([value, all]) => ({ value, count: all.length }));
  return counts.sort((a, b) => b.count - a.count)[0]?.value;
}

/** A URL holds encoded text, and an OpenAPI example the plain one. */
function decodeQuery(text: string) {
  try {
    return decodeURIComponent(text.replaceAll("+", " "));
  } catch {
    return text;
  }
}

const listOrNothing = <T>(list: T[]) => (list.length ? list : undefined);
const compact = (object: Json): Json => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
