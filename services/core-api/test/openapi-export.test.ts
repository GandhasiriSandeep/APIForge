import { expect, test } from "vitest";
import type { RequestContent } from "../src/collections/content.js";
import type { ImportedFolder } from "../src/collections/imported.js";
import { toOpenApi } from "../src/collections/openapi-export.js";
import { parseOpenApi } from "../src/collections/openapi.js";

const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });
const content = (over: Partial<RequestContent> = {}): RequestContent => ({
  method: "GET", url: "{{baseUrl}}/a", params: [], headers: [], auth: { type: "none" }, body: { type: "none" }, ...over,
});
type Requests = ImportedFolder["requests"];
const collection = (requests: Requests, folders: ImportedFolder[] = []) => ({ name: "Shop", description: null, folders, requests });
const exported = (...contents: RequestContent[]) => toOpenApi(collection(contents.map((c, i) => ({ name: `R${i + 1}`, content: c })))) as { file: any; warnings: any[] };
const operation = (c: RequestContent) => {
  const { file } = exported(c);
  const [path, item] = Object.entries<any>(file.paths)[0]!;
  return { path, ...item[c.method.toLowerCase()] };
};
/** What comes back when the file is imported again. */
const again = (c: RequestContent) => parseOpenApi(JSON.parse(JSON.stringify(exported(c).file))).requests[0]!.content;

test("a collection becomes an OpenAPI file, with folders as tags", () => {
  const list = { name: "List refunds", content: content({ url: "https://x.test/v1/refunds" }) };
  const { file, warnings } = toOpenApi({
    ...collection([{ name: "Ping!", content: content({ url: "https://x.test/ping", method: "HEAD" }) }], [
      { name: "Admin", requests: [], folders: [{ name: "Refunds", folders: [], requests: [list, { ...list, content: { ...list.content, method: "POST" } }] }] },
      { name: "Empty", folders: [], requests: [] },
    ]),
    description: "All of it",
  });
  const responses = { default: { description: "Not described yet" } };
  expect(warnings).toEqual([]);
  expect(file).toEqual({
    openapi: "3.0.3",
    info: { title: "Shop", description: "All of it", version: "1.0.0" },
    servers: [{ url: "https://x.test" }],
    tags: [{ name: "Admin / Refunds" }],
    paths: {
      "/ping": { head: { summary: "Ping!", operationId: "ping", responses } },
      "/v1/refunds": {
        get: { summary: "List refunds", operationId: "listRefunds", tags: ["Admin / Refunds"], responses },
        post: { summary: "List refunds", operationId: "listRefunds2", tags: ["Admin / Refunds"], responses },
      },
    },
  });
});

test.each<[string, Partial<RequestContent>]>([
  ["variables in the path", { url: "{{baseUrl}}/users/{{id}}/a" }],
  ["parameters", { url: "{{baseUrl}}/a?x=1&y={{y}}", params: [row("x", "1"), row("off", "2", false), row("y", "{{y}}")] }],
  ["characters with a meaning in a URL", { url: "{{baseUrl}}/a?q=a%26b%23%2B%25", params: [row("q", "a%26b%23%2B%25")] }],
  ["headers", { headers: [row("X-A", "1"), row("X-B", "2", false)] }],
  ["bearer auth", { auth: { type: "bearer", token: "{{my.token}}" } }],
  ["basic auth", { auth: { type: "basic", username: "{{basicAuth_username}}", password: "{{basicAuth_password}}" } }],
  ["an API key", { auth: { type: "apikey", key: "X-Key", value: "{{k}}", in: "query" } }],
  ["JSON", { method: "POST", body: { type: "json", content: JSON.stringify({ a: 1, b: ["x"], c: null, d: "{{d}}" }, null, 2) } }],
  ["JSON of another type", { method: "PATCH", headers: [row("Content-Type", "application/merge-patch+json")], body: { type: "json", content: "{}" } }],
  ["text", { method: "POST", headers: [row("Content-Type", "application/xml")], body: { type: "raw", content: "<a/>" } }],
  ["a form", { method: "POST", body: { type: "urlencoded", fields: [row("a", "1"), row("b", "é", false)] } }],
  ["form-data with a file", { method: "POST", body: { type: "form-data", fields: [{ ...row("a", "1"), isFile: false }, { ...row("f", ""), isFile: true }] } }],
])("%s survive an export and import", (_what, over) => {
  expect(again(content(over))).toEqual(content(over));
});

test("the most common address is the server, others are named with their requests", () => {
  const { file } = exported(content({ url: "https://b.test/1" }), content({ url: "{{host}}:8443/2" }), content({ url: "{{host}}:8443/3" }), content({ url: "x.test/4#top" }));
  expect(file.servers).toEqual([{ url: "{host}:8443", variables: { host: { default: "" } } }]);
  expect(file.paths["/1"].get.servers).toEqual([{ url: "https://b.test" }]);
  expect(file.paths["/2"].get.servers).toBeUndefined();
  expect(file.paths["/4"].get.servers).toEqual([{ url: "http://x.test" }]);
});

test("typed credentials are not in the file", () => {
  const { file } = exported(
    content({ auth: { type: "bearer", token: "s3cret" }, headers: [row("X-Api-Key", "s3cret")] }),
    content({ url: "{{baseUrl}}/b", headers: [row("Authorization", "Bearer s3cret")] }),
    content({ url: "{{baseUrl}}/c", headers: [row("Authorization", "Custom s3cret")] }),
    content({ url: "{{baseUrl}}/d", auth: { type: "apikey", key: "X Key", value: "s3cret", in: "header" } }),
  );
  expect(JSON.stringify(file)).not.toContain("s3cret");
  expect(file.components.securitySchemes).toEqual({
    bearerAuth: { type: "http", scheme: "bearer" },
    Authorization: { type: "apiKey", in: "header", name: "Authorization" },
    X_Key: { type: "apiKey", in: "header", name: "X Key" },
  });
  expect(file.paths["/a"].get.security).toEqual([{ bearerAuth: [] }]);
  expect(file.paths["/b"].get).toMatchObject({ security: [{ bearerAuth: [] }] });
  expect(file.paths["/b"].get.parameters).toBeUndefined();
});

test("two kinds of auth with the same name stay apart", () => {
  const { file } = exported(content({ auth: { type: "bearer", token: "{{key}}" } }), content({ url: "/b", auth: { type: "apikey", key: "K", value: "{{key}}", in: "header" } }));
  expect(Object.keys(file.components.securitySchemes)).toEqual(["key", "key_2"]);
});

test("JSON with variables outside of quotes still gives an example and a schema", () => {
  const body = { type: "json" as const, content: '{"n": {{n}}, "s": "a {{b}} \\" {{c}}", "ok": true, "x": 1.5, "l": [{"id": 1}]}' };
  expect(operation(content({ method: "POST", body })).requestBody.content["application/json"]).toEqual({
    example: { n: "{{n}}", s: 'a {{b}} " {{c}}', ok: true, x: 1.5, l: [{ id: 1 }] },
    schema: {
      type: "object",
      properties: {
        n: { type: "string" }, s: { type: "string" }, ok: { type: "boolean" }, x: { type: "number" },
        l: { type: "array", items: { type: "object", properties: { id: { type: "integer" } } } },
      },
    },
  });
  expect(operation(content({ method: "POST", body: { type: "json", content: "{oops" } })).requestBody.content["application/json"]).toEqual({ schema: {}, example: "{oops" });
});

test("a parameter that is given twice becomes a list", () => {
  const { parameters } = operation(content({ url: "/a?t=1&t=2", params: [row("t", "1"), row("t", "2"), row("t", "3", false)] }));
  expect(parameters).toEqual([{ name: "t", in: "query", required: true, schema: { type: "array", items: { type: "string" } }, example: ["1", "2"] }]);
});

test("paths that differ only in the name of a variable are one path", () => {
  const { file } = exported(content({ url: "{{baseUrl}}/u/{{id}}" }), content({ method: "DELETE", url: "{{baseUrl}}/u/{{userId}}" }));
  expect(Object.keys(file.paths)).toEqual(["/u/{id}"]);
  expect(file.paths["/u/{id}"].delete.parameters).toMatchObject([{ name: "id", in: "path", required: true }]);
});

test("a variable that is in the path twice is described twice", () => {
  const { path, parameters } = operation(content({ url: "/{{a b}}/{{a b}}" }));
  expect(path).toBe("/{a_b}/{a_b_2}");
  expect(parameters.map((p: any) => p.name)).toEqual(["a_b", "a_b_2"]);
});

test("says what has no place in the file", () => {
  const { file, warnings } = exported(
    content(),
    content({ url: "{{baseUrl}}/a?x=1" }),
    content({ url: "" }),
    { ...content({ url: "h:443" }), method: "GRPC", grpc: { service: "a.S", method: "M", protos: [] } },
    content({ url: "{{baseUrl}}/b", body: { type: "json", content: "{}" } }),
  );
  expect(Object.keys(file.paths)).toEqual(["/a", "/b"]);
  expect(file.paths["/b"].get.requestBody).toBeUndefined();
  expect(warnings).toEqual([
    { message: "Left out, because OpenAPI can describe a path and method only once", requests: ["R2"] },
    { message: "Left out, because there is no URL", requests: ["R3"] },
    { message: "Left out, because OpenAPI does not describe gRPC", requests: ["R4"] },
    { message: "Their body was left out, because OpenAPI does not allow one with GET or HEAD", requests: ["R5"] },
  ]);
});

test("a server that is only a variable leaves baseUrl to be filled in", () => {
  const { variables } = parseOpenApi(exported(content()).file);
  expect(variables).toEqual([{ key: "baseUrl", value: "", isSecret: false }]);
});

test("other variables in the server come back as variables to fill in", () => {
  const { variables, warnings } = parseOpenApi(exported(content({ url: "https://{{host}}:{{port}}/a" })).file);
  expect(variables).toEqual([
    { key: "baseUrl", value: "https://{{host}}:{{port}}", isSecret: false },
    { key: "host", value: "", isSecret: false },
    { key: "port", value: "", isSecret: false },
  ]);
  expect(warnings).toEqual([{ message: "Fill in these variables in the new environment before you send: host, port", requests: [] }]);
});
