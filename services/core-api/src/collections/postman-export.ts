import type { RequestContent } from "./content.js";
import type { ImportedCollection, ImportedFolder } from "./imported.js";

/**
 * Writes a collection as Postman's format v2.1, which `parsePostman` reads back.
 * The format has no gRPC requests, so those are left out.
 */
export function toPostman({ name, description, ...root }: Pick<ImportedCollection, "name" | "description" | "folders" | "requests">) {
  return {
    info: {
      name,
      ...(description && { description }),
      schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
    },
    item: items(root),
  };
}

function items({ folders, requests }: Omit<ImportedFolder, "name">): object[] {
  return [
    ...folders.map((f) => ({ name: f.name, item: items(f) })),
    ...requests.filter(({ content }) => !content.grpc).map(({ name, content }) => ({
      name,
      request: { method: content.method, header: content.headers.map(entry), auth: auth(content.auth), ...body(content.body), url: url(content) },
      response: [],
    })),
  ];
}

type Row = { key: string; value: string; enabled: boolean };
const entry = ({ key, value, enabled }: Row) => ({ key, value, ...(!enabled && { disabled: true }) });

/** Postman sends the parts and only shows `raw`, so both have to be there. */
function url({ url: raw, params }: RequestContent) {
  const [, protocol, host = "", path = "", query = "", hash] = /^(?:([a-z][a-z\d+.-]*):\/\/)?([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/is.exec(raw) ?? [];
  const [, name = "", port] = /^(.*?)(?::(\d+|\{\{[^{}]+\}\}))?$/s.exec(host) ?? [];
  const segments = path ? path.slice(1).split("/") : [];
  // Postman reads ":id" as a path variable. Here it is plain text, so its value is itself.
  const variables = segments.filter((s) => /^:./.test(s)).map((s) => ({ key: s.slice(1), value: s }));
  const withoutEquals = new Set(query.split("&").filter((pair) => !pair.includes("=")));
  return {
    raw,
    ...(protocol && { protocol }),
    // A dot inside {{base.url}} does not separate anything.
    ...(name && { host: name.match(/(?:\{\{[^{}]*\}\}|[^.])+/g) ?? [name] }),
    ...(port && { port }),
    ...(segments.length > 0 && { path: segments }),
    ...(params.length > 0 && { query: params.map((p) => ({ ...entry(p), ...(!p.value && withoutEquals.has(p.key) && { value: null }) })) }),
    ...(hash !== undefined && { hash }),
    ...(variables.length > 0 && { variable: variables }),
  };
}

function auth(source: RequestContent["auth"]) {
  if (source.type === "none") return { type: "noauth" };
  const { type, ...values } = source;
  return { type, [type]: Object.entries(values).map(([key, value]) => ({ key, value, type: "string" })) };
}

function body(source: RequestContent["body"]) {
  switch (source.type) {
    case "none":
      return {};
    case "json":
    case "raw":
      return { body: { mode: "raw", raw: source.content, options: { raw: { language: source.type === "json" ? "json" : "text" } } } };
    case "urlencoded":
      return { body: { mode: "urlencoded", urlencoded: source.fields.map((f) => ({ ...entry(f), type: "text" })) } };
    case "form-data":
      return {
        body: {
          mode: "formdata",
          formdata: source.fields.map(({ isFile, ...f }) => {
            const { value, ...rest } = entry(f);
            return isFile ? { ...rest, type: "file", src: value } : { ...rest, type: "text", value };
          }),
        },
      };
    case "binary":
      return { body: { mode: "file", file: { src: source.fileName } } };
  }
}
