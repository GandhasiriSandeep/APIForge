import { ApiError } from "../errors.js";
import { methodSchema } from "../runs/compose.js";
import { requestContent, type RequestContent } from "./content.js";
import { createWarnings, MAX_ITEMS, nameOf, tooLarge, type ImportedCollection, type ImportedFolder, type Warn } from "./imported.js";
import { createSampler } from "./sample.js";

export type Json = Record<string, unknown>;
type Row = { key: string; value: string; enabled: boolean };
type Variable = ImportedCollection["variables"][number];
/** Follows a $ref, if there is one. Gives an empty object for anything that is missing or not an object. */
export type Resolve = (value: unknown) => Json;

// Lower-case, as in a path item.
const OPERATIONS = ["get", "post", "put", "patch", "delete", "head", "options", "trace"];
const FORM = "application/x-www-form-urlencoded";

export function isOpenApi(file: unknown): file is Json {
  if (!isObject(file)) return false;
  // YAML reads an unquoted 2.0 as a number.
  return /^3\./.test(String(file.openapi)) || /^2(\.|$)/.test(String(file.swagger));
}

/** Reads OpenAPI 3.0 and 3.1, and Swagger 2.0. */
export function parseOpenApi(file: Json): ImportedCollection {
  if (!isObject(file.paths) && file.paths !== undefined) throw new ApiError(400, "invalid_file", "This OpenAPI file has no valid list of paths.");
  const { warn, warnings } = createWarnings();
  const info = asObject(file.info);
  const variables = new Map<string, Variable>(readBaseUrl(file, warn).map((v) => [v.key, v]));
  const folders = new Map<string, ImportedFolder>();
  for (const tag of asList(file.tags)) folderFor(nameOf(asObject(tag).name));
  const requests: ImportedFolder["requests"] = [];

  function folderFor(name: string) {
    const folder = folders.get(name) ?? { name, folders: [], requests: [] };
    folders.set(name, folder);
    return folder;
  }

  let count = 0;
  for (const [path, rawItem] of Object.entries(asObject(file.paths))) {
    const pathItem = createResolver(file, (message) => warn(message))(rawItem);
    for (const method of OPERATIONS) {
      if (!isObject(pathItem[method])) continue;
      if (++count > MAX_ITEMS) throw tooLarge();
      const operation = pathItem[method];
      const name = nameOf(operation.summary || operation.operationId || `${method.toUpperCase()} ${path}`);
      const warnHere = (message: string) => warn(message, name);
      if (!methodSchema.safeParse(method.toUpperCase()).success) {
        warnHere(`Not imported, because the method ${method.toUpperCase()} is not supported`);
        continue;
      }
      const content = readOperation({ file, path, method, pathItem, operation, variables, warn: warnHere });
      const [tag] = asList(operation.tags);
      if (content) (typeof tag === "string" ? folderFor(nameOf(tag)).requests : requests).push({ name, content });
    }
  }

  const empty = [...variables.values()].filter((v) => !v.value && v.key !== "baseUrl").map((v) => v.key);
  if (empty.length) warn(`Fill in these variables in the new environment before you send: ${empty.join(", ")}`);
  return {
    name: nameOf(info.title),
    description: typeof info.description === "string" && info.description ? info.description : null,
    folders: [...folders.values()].filter((f) => f.requests.length),
    requests,
    variables: [...variables.values()],
    warnings: warnings(),
  };
}

type Operation = { file: Json; path: string; method: string; pathItem: Json; operation: Json; variables: Map<string, Variable>; warn: (message: string) => void };

function readOperation({ file, path, method, pathItem, operation, variables, warn }: Operation): RequestContent | null {
  const resolve = createResolver(file, warn);
  const sample = createSampler(resolve);

  // The operation's own parameters replace those of the path with the same name and place.
  const parameters = new Map<string, Json>();
  for (const raw of [...asList(pathItem.parameters), ...asList(operation.parameters)]) {
    const parameter = resolve(raw);
    if (typeof parameter.name === "string") parameters.set(`${parameter.in} ${parameter.name}`, parameter);
  }
  const all = [...parameters.values()];
  const place = (where: string) => all.filter((p) => p.in === where);
  const valueOf = (p: Json) => toText(exampleOf(p, resolve) ?? sample.given(p.schema ?? p));
  const toRow = (p: Json): Row => ({ key: p.name as string, value: valueOf(p), enabled: p.required === true });

  // OpenAPI says to ignore these three: they are described elsewhere.
  const headers = place("header").filter((p) => !/^(accept|content-type|authorization)$/i.test(p.name as string)).map(toRow);
  if (place("cookie").some((p) => p.required === true)) warn("Cookie parameters were left out");

  const filledPath = path.replace(/\{([^{}]+)\}/g, (_match, key: string) => {
    const parameter = parameters.get(`path ${key}`);
    const value = parameter ? valueOf(parameter) : "";
    return value ? encodeURIComponent(value) : `{{${key}}}`;
  });
  // In a URL these have a meaning of their own.
  const encodeQuery = (text: string) => text.replace(/[&#+%]/g, encodeURIComponent);
  const params = place("query").map(toRow).map((p) => ({ ...p, key: encodeQuery(p.key), value: encodeQuery(p.value) }));
  const query = params
    .filter((p) => p.enabled)
    .map((p) => (p.value ? `${p.key}=${p.value}` : p.key))
    .join("&");

  const body = file.swagger === undefined
    ? readBody(asObject(resolve(operation.requestBody).content), { resolve, sample, headers, warn })
    : readSwaggerBody(all, asList(operation.consumes ?? file.consumes), { resolve, sample, headers, warn });

  const parsed = requestContent.safeParse({
    method: method.toUpperCase(),
    url: `{{baseUrl}}${filledPath}${query && `?${query}`}`,
    params,
    headers,
    auth: readAuth(file, operation, resolve, variables, warn),
    body,
  });
  if (!parsed.success) warn("Not imported, because it is not a valid request");
  return parsed.data ?? null;
}

type BodyTools = { resolve: Resolve; sample: ReturnType<typeof createSampler>; headers: Row[]; warn: (message: string) => void };

/** `content` has an entry per media type. JSON is preferred, then a form, then whatever comes first. */
function readBody(content: Json, { resolve, sample, headers, warn }: BodyTools): RequestContent["body"] {
  const types = Object.keys(content);
  const type = types.find(isJson) ?? types.find((t) => t.startsWith(FORM)) ?? types[0];
  if (!type) return { type: "none" };
  const media = resolve(content[type]);
  const example = exampleOf(media, resolve);
  const setType = () => headers.push({ key: "Content-Type", value: type, enabled: true });

  if (isJson(type)) {
    if (type !== "*/*" && !/^application\/json\s*(;|$)/i.test(type)) setType();
    return { type: "json", content: JSON.stringify(example ?? sample.full(media.schema), null, 2) };
  }
  if (type.startsWith(FORM) || type.startsWith("multipart/form-data")) {
    const schema = resolve(media.schema);
    const given = asObject(example);
    const required = asList(schema.required);
    const fields = Object.entries(asObject(schema.properties)).map(([key, property]) => ({
      key,
      value: toText(given[key] ?? sample.given(property)),
      enabled: required.includes(key) || Object.hasOwn(given, key),
      property: resolve(property),
    }));
    if (type.startsWith(FORM)) return { type: "urlencoded", fields };
    return {
      type: "form-data",
      fields: fields.map(({ property, ...field }) => {
        if (isFile(property) || isFile(resolve(property.items))) return { ...field, value: "", isFile: true };
        // In form-data an object is sent as JSON.
        return { ...field, value: field.value || (property.properties ? JSON.stringify(sample.full(property)) : ""), isFile: false };
      }),
    };
  }
  if (/^text\/|[/+]xml|yaml/.test(type)) {
    setType();
    return { type: "raw", content: toText(example) };
  }
  if (/^(image|audio|video|font)\/|^application\/(octet-stream|pdf|zip|gzip)/.test(type)) {
    if (!type.includes("*")) setType();
    return { type: "binary", fileName: "" };
  }
  warn(`A body of type ${type} is not supported yet, so these have no body`);
  return { type: "none" };
}

/** Swagger 2.0 describes the body with parameters. This puts them in the form of OpenAPI 3. */
function readSwaggerBody(parameters: Json[], consumes: unknown[], tools: BodyTools): RequestContent["body"] {
  const types = consumes.filter((c) => typeof c === "string");
  const body = parameters.find((p) => p.in === "body");
  if (body) return readBody(Object.fromEntries((types.length ? types : ["application/json"]).map((t) => [t, { schema: body.schema }])), tools);

  const form = parameters.filter((p) => p.in === "formData");
  if (!form.length) return { type: "none" };
  const isUpload = form.some((p) => p.type === "file") || (types.length > 0 && !types.some((t) => t.startsWith(FORM)));
  const schema = {
    properties: Object.fromEntries(form.map((p) => [p.name, p])),
    required: form.filter((p) => p.required === true).map((p) => p.name),
  };
  return readBody({ [isUpload ? "multipart/form-data" : FORM]: { schema } }, tools);
}

function readAuth(file: Json, operation: Json, resolve: Resolve, variables: Map<string, Variable>, warn: (message: string) => void): RequestContent["auth"] {
  const [requirement] = asList(operation.security ?? file.security);
  const [schemeName, ...others] = Object.keys(asObject(requirement));
  if (!schemeName) return { type: "none" };
  if (others.length) warn("These need more than one kind of auth. Only the first was set up");

  const schemes = asObject(file.swagger === undefined ? asObject(file.components).securitySchemes : file.securityDefinitions);
  const scheme = Object.hasOwn(schemes, schemeName) ? resolve(schemes[schemeName]) : {};
  const variable = (suffix: string, isSecret: boolean) => {
    const key = (schemeName.replace(/[^\w.-]/g, "_") + suffix).slice(0, 255);
    if (!variables.has(key)) variables.set(key, { key, value: "", isSecret });
    return `{{${key}}}`;
  };
  const kind = scheme.type === "http" ? String(scheme.scheme).toLowerCase() : scheme.type;

  switch (kind) {
    case "basic":
      return { type: "basic", username: variable("_username", false), password: variable("_password", true) };
    case "bearer":
      return { type: "bearer", token: variable("", true) };
    case "oauth2":
    case "openIdConnect":
      warn("These use OAuth. APIForge cannot get a token yet, so put one in the variable yourself");
      return { type: "bearer", token: variable("", true) };
    case "apiKey":
      if ((scheme.in === "header" || scheme.in === "query") && typeof scheme.name === "string" && scheme.name) {
        return { type: "apikey", key: scheme.name, value: variable("", true), in: scheme.in };
      }
      warn("Auth with a cookie is not supported yet, so these have no auth");
      return { type: "none" };
    default:
      warn(`The auth "${schemeName}" is not supported yet, so these have no auth`);
      return { type: "none" };
  }
}

/** The variable baseUrl, and those that its value needs. */
function readBaseUrl(file: Json, warn: Warn): Variable[] {
  let url = "";
  if (file.swagger !== undefined) {
    const schemes = asList(file.schemes);
    const scheme = schemes.length && !schemes.includes("https") ? String(schemes[0]) : "https";
    const basePath = typeof file.basePath === "string" ? file.basePath : "";
    url = typeof file.host === "string" && file.host ? `${scheme}://${file.host}${basePath}` : basePath;
  } else {
    const urls = asList(file.servers).map((raw) => {
      const server = asObject(raw);
      const values = asObject(server.variables);
      return toText(server.url).replace(/\{([^{}]+)\}/g, (match, key: string) => toText(asObject(values[key]).default) || match);
    });
    url = urls[0] ?? "";
    if (urls.length > 1) warn(`This API runs in several places. baseUrl is set to the first. The others are ${urls.slice(1).join(", ")}`);
  }
  url = url.replace(/\/+$/, "");
  if (url === "{baseUrl}") url = "";
  // Parts without a default become variables of their own.
  const parts: string[] = [];
  url = url.replace(/\{([^{}]+)\}/g, (_match, name: string) => {
    const key = name.replace(/[^\w.-]/g, "_");
    parts.push(key);
    return `{{${key}}}`;
  });
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) warn("The file does not give the full address of the API. Set baseUrl in the new environment");
  return [{ key: "baseUrl", value: url, isSecret: false }, ...parts.map((key) => ({ key, value: "", isSecret: false }))];
}

function createResolver(file: Json, warn: (message: string) => void): Resolve {
  return (value) => {
    const seen = new Set<string>();
    let current = value;
    while (isObject(current) && typeof current.$ref === "string") {
      const ref = current.$ref;
      const target = seen.has(ref) || !ref.startsWith("#/") ? undefined : lookUp(file, ref);
      if (target === undefined) {
        warn(ref.startsWith("#/") ? `The file refers to ${ref}, which is not in it` : `The file refers to another file, ${ref}, which was not read`);
        return {};
      }
      seen.add(ref);
      current = target;
    }
    return asObject(current);
  };
}

function lookUp(file: Json, ref: string): unknown {
  let current: unknown = file;
  for (const part of ref.slice(2).split("/")) {
    const key = safeDecode(part).replaceAll("~1", "/").replaceAll("~0", "~");
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, key)) return undefined;
    current = (current as Json)[key];
  }
  return current;
}

function safeDecode(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** The example written next to a parameter or body, if any. */
function exampleOf(source: Json, resolve: Resolve): unknown {
  if (source.example !== undefined) return source.example;
  const [first] = Object.values(asObject(source.examples));
  return first === undefined ? undefined : resolve(first).value;
}

// "*/*" accepts anything, and JSON is by far the most likely.
const isJson = (type: string) => type === "*/*" || /^[^;]*[/+]json\s*(;|$)/i.test(type);
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const asObject = (value: unknown): Json => (isObject(value) ? value : {});
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** OpenAPI 3.0 says "binary", 3.1 names a media type, and Swagger 2.0 has a type of its own. */
const isFile = (schema: Json) => schema.type === "file" || schema.format === "binary" || (typeof schema.contentMediaType === "string" && !schema.contentEncoding);

function toText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(toText).join(",");
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}
