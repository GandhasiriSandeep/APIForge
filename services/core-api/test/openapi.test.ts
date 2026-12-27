import { expect, test } from "vitest";
import { parseImport } from "../src/collections/import-file.js";
import { parseOpenApi } from "../src/collections/openapi.js";

const doc = (paths: object, over: object = {}) => ({ openapi: "3.0.3", info: { title: "Shop" }, servers: [{ url: "https://x.test/v1/" }], paths, ...over });
const op = (operation: object, over: object = {}, method = "get", path = "/a") => parseOpenApi(doc({ [path]: { [method]: operation } }, over));
const contentOf = (...args: Parameters<typeof op>) => op(...args).requests[0]!.content;
const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });
const json = (schema: object) => ({ requestBody: { content: { "application/json": { schema } } } });
const bodyOf = (schema: object, over: object = {}) => {
  const { body } = contentOf(json(schema), over, "post");
  return body.type === "json" ? JSON.parse(body.content) : body;
};

test("operations become requests, in a folder for their first tag", () => {
  const parsed = parseOpenApi(
    doc(
      { "/b": { get: { tags: ["B"], operationId: "getB" }, delete: { tags: ["A", "B"], summary: "Delete b" } }, "/c": { put: {} } },
      { info: { title: "Shop", description: "All of it" }, tags: [{ name: "A" }, { name: "Unused" }] },
    ),
  );
  expect(parsed).toMatchObject({
    name: "Shop",
    description: "All of it",
    folders: [
      { name: "A", requests: [{ name: "Delete b", content: { method: "DELETE", url: "{{baseUrl}}/b" } }] },
      { name: "B", requests: [{ name: "getB" }] },
    ],
    requests: [{ name: "PUT /c" }],
    variables: [{ key: "baseUrl", value: "https://x.test/v1", isSecret: false }],
    warnings: [],
  });
});

test("parameters come over with their example, and optional ones are switched off", () => {
  const parameters = [
    { name: "id", in: "path", required: true, schema: { type: "integer" } },
    { name: "kind", in: "path", required: true, example: "big one" },
    { name: "page", in: "query", required: true, schema: { default: 1 } },
    { name: "sort", in: "query", schema: { enum: ["asc", "desc"] } },
    { name: "X-Trace", in: "header", required: true, schema: { type: "string" } },
    { name: "Authorization", in: "header", required: true },
  ];
  expect(contentOf({ parameters }, {}, "get", "/a/{id}/{kind}")).toMatchObject({
    url: "{{baseUrl}}/a/{{id}}/big%20one?page=1",
    params: [row("page", "1"), row("sort", "asc", false)],
    headers: [row("X-Trace", "")],
  });
});

test("an operation overrides a parameter of its path, and references are followed", () => {
  const parsed = parseOpenApi(
    doc(
      { "/a": { parameters: [{ $ref: "#/components/parameters/Page" }, { name: "q", in: "query", example: "x" }], get: { parameters: [{ name: "q", in: "query", required: true, example: "y" }] } } },
      { components: { parameters: { Page: { name: "page", in: "query", required: true, example: 2 } } } },
    ),
  );
  expect(parsed.requests[0]!.content.params).toEqual([row("page", "2"), row("q", "y")]);
});

test("a JSON body is made from the example or the schema", () => {
  const schemas = {
    Order: {
      allOf: [
        { type: "object", properties: { id: { type: "integer", readOnly: true }, at: { type: "string", format: "date-time" } } },
        { properties: { lines: { type: "array", items: { $ref: "#/components/schemas/Line" } }, parent: { $ref: "#/components/schemas/Order" } } },
      ],
    },
    Line: { type: "object", properties: { sku: { type: "string", example: "A1" }, qty: { type: ["null", "integer"] }, gift: { type: "boolean" }, size: { enum: ["S", "M"] }, any: { oneOf: [{ type: "number" }] } } },
  };
  expect(bodyOf({ $ref: "#/components/schemas/Order" }, { components: { schemas } })).toEqual({
    at: "2026-01-01T00:00:00Z",
    lines: [{ sku: "A1", qty: 0, gift: true, size: "S", any: 0 }],
    parent: null,
  });
  const example = { requestBody: { content: { "application/json": { examples: { one: { value: { a: 1 } } }, schema: { type: "string" } } } } };
  const { body } = contentOf(example, {}, "post");
  expect(body).toEqual({ type: "json", content: '{\n  "a": 1\n}' });
});

test("a schema that branches into itself stays small", () => {
  const properties = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i}`, { $ref: `#/components/schemas/S${i}` }]));
  const schemas = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`S${i}`, { type: "object", properties }]));
  expect(JSON.stringify(bodyOf({ $ref: "#/components/schemas/S0" }, { components: { schemas } })).length).toBeLessThan(100_000);
});

test("form and other bodies", () => {
  const body = (type: string, media: object) => op({ requestBody: { content: { [type]: media } } }, {}, "post");
  expect(body("application/x-www-form-urlencoded", { schema: { required: ["a"], properties: { a: { example: 1 }, b: {} } } }).requests[0]!.content.body).toEqual({
    type: "urlencoded",
    fields: [row("a", "1"), row("b", "", false)],
  });
  expect(body("application/merge-patch+json", { example: {} }).requests[0]!.content).toMatchObject({ body: { type: "json" }, headers: [row("Content-Type", "application/merge-patch+json")] });
  expect(body("application/xml", { example: "<a/>" }).requests[0]!.content).toMatchObject({ body: { type: "raw", content: "<a/>" }, headers: [row("Content-Type", "application/xml")] });
  expect(body("*/*", { schema: { type: "object" } }).requests[0]!.content).toMatchObject({ body: { type: "json", content: "{}" }, headers: [] });
  const upload = body("multipart/form-data", {
    schema: {
      required: ["photo"],
      properties: { photo: { type: "string", format: "binary" }, more: { type: "array", items: { type: "string", format: "binary" } }, note: { example: "hi" }, meta: { type: "object", properties: { a: { type: "integer" } } } },
    },
  });
  const field = (key: string, value: string, isFile: boolean, enabled = false) => ({ key, value, enabled, isFile });
  expect(upload.requests[0]!.content.body).toEqual({
    type: "form-data",
    fields: [field("photo", "", true, true), field("more", "", true), field("note", "hi", false), field("meta", '{"a":0}', false)],
  });
  expect(upload.warnings).toEqual([]);
  expect(body("image/png", {}).requests[0]!.content).toMatchObject({ body: { type: "binary", fileName: "" }, headers: [row("Content-Type", "image/png")] });
  expect(body("application/octet-stream", {}).requests[0]!.content).toMatchObject({ body: { type: "binary" } });
});

test("security becomes auth with empty secret variables to fill in", () => {
  const securitySchemes = {
    "my key": { type: "apiKey", in: "query", name: "k" },
    jwt: { type: "http", scheme: "Bearer" },
    login: { type: "http", scheme: "basic" },
    oauth: { type: "oauth2", flows: {} },
    session: { type: "apiKey", in: "cookie", name: "sid" },
  };
  const parsed = parseOpenApi(
    doc(
      {
        "/default": { get: {} },
        "/open": { get: { security: [] } },
        "/key": { get: { security: [{ "my key": [] }] } },
        "/login": { get: { security: [{ login: [] }] } },
        "/oauth": { get: { security: [{ oauth: ["read"] }] } },
        "/session": { get: { security: [{ session: [] }] } },
      },
      { components: { securitySchemes }, security: [{ jwt: [] }] },
    ),
  );
  expect(Object.fromEntries(parsed.requests.map((r) => [r.name, r.content.auth]))).toEqual({
    "GET /default": { type: "bearer", token: "{{jwt}}" },
    "GET /open": { type: "none" },
    "GET /key": { type: "apikey", key: "k", value: "{{my_key}}", in: "query" },
    "GET /login": { type: "basic", username: "{{login_username}}", password: "{{login_password}}" },
    "GET /oauth": { type: "bearer", token: "{{oauth}}" },
    "GET /session": { type: "none" },
  });
  expect(parsed.variables.slice(1)).toEqual([
    { key: "jwt", value: "", isSecret: true },
    { key: "my_key", value: "", isSecret: true },
    { key: "login_username", value: "", isSecret: false },
    { key: "login_password", value: "", isSecret: true },
    { key: "oauth", value: "", isSecret: true },
  ]);
  const messages = parsed.warnings.map((w) => w.message).join("\n");
  expect(messages).toMatch(/OAuth/);
  expect(messages).toMatch(/cookie/);
  expect(messages).toMatch(/Fill in .*jwt, my_key/);
});

test("reads Swagger 2.0", () => {
  const parsed = parseOpenApi({
    swagger: "2.0", info: { title: "Old" }, host: "x.test", basePath: "/v2", schemes: ["http", "https"], consumes: ["application/json"],
    securityDefinitions: { login: { type: "basic" } }, security: [{ login: [] }],
    definitions: { Pet: { properties: { name: { type: "string" } } } },
    paths: {
      "/pets": { post: { parameters: [{ in: "body", name: "b", schema: { $ref: "#/definitions/Pet" } }, { in: "query", name: "n", type: "integer", default: 3, required: true }] } },
      "/form": { post: { consumes: ["application/x-www-form-urlencoded"], parameters: [{ in: "formData", name: "f", type: "string", required: true }] } },
      "/file": { post: { consumes: ["multipart/form-data"], parameters: [{ in: "formData", name: "f", type: "file" }] } },
    },
  });
  expect(parsed.variables[0]).toEqual({ key: "baseUrl", value: "https://x.test/v2", isSecret: false });
  expect(parsed.requests[0]!.content).toEqual({
    method: "POST", url: "{{baseUrl}}/pets?n=3", params: [row("n", "3")], headers: [],
    auth: { type: "basic", username: "{{login_username}}", password: "{{login_password}}" },
    body: { type: "json", content: '{\n  "name": "string"\n}' },
  });
  expect(parsed.requests[1]!.content.body).toEqual({ type: "urlencoded", fields: [row("f", "")] });
  expect(parsed.requests[2]!.content.body).toEqual({ type: "form-data", fields: [{ key: "f", value: "", enabled: false, isFile: true }] });
});

test("says when the address of the API is unclear", () => {
  const base = (servers: unknown) => {
    const { variables, warnings } = parseOpenApi(doc({}, { servers }));
    return [variables[0]!.value, warnings.map((w) => w.message).join()];
  };
  expect(base([{ url: "https://{env}.x.test:{port}", variables: { env: { default: "eu" }, port: { default: 81 } } }])).toEqual(["https://eu.x.test:81", ""]);
  expect(base([{ url: "https://a.test" }, { url: "https://b.test" }])).toEqual(["https://a.test", expect.stringContaining("https://b.test")]);
  expect(base(undefined)).toEqual(["", expect.stringContaining("baseUrl")]);
  expect(base([{ url: "/api" }])).toEqual(["/api", expect.stringContaining("baseUrl")]);
});

test("broken parts are named and the rest is imported", () => {
  const parsed = parseOpenApi(
    doc({ "/a": { get: { parameters: [{ $ref: "#/nope" }, { $ref: "other.yaml#/P" }] }, trace: {} }, "/b": null, "/loop": { $ref: "#/paths/~1loop" }, "/ok": { get: {} } }),
  );
  expect(parsed.requests.map((r) => r.name)).toEqual(["GET /a", "GET /ok"]);
  const messages = parsed.warnings.map((w) => w.message).join("\n");
  expect(messages).toContain("#/nope");
  expect(messages).toContain("other.yaml#/P");
  expect(messages).toContain("TRACE");
});

test("reads the kind of file from its contents, as JSON or YAML", () => {
  expect(parseImport("openapi: 3.1.0\ninfo:\n  title: Y\npaths:\n  /a:\n    get: {}\n")).toMatchObject({ source: "OpenAPI", collection: { name: "Y", requests: [{ name: "GET /a" }] } });
  expect(parseImport("swagger: 2.0\ninfo: {title: Z}\nhost: h\npaths: {}")).toMatchObject({ collection: { name: "Z" } });
  expect(parseImport(`\uFEFF${JSON.stringify(doc({}))}`)).toMatchObject({ source: "OpenAPI" });
  const postman = { info: { name: "P", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" }, item: [] };
  expect(parseImport(JSON.stringify(postman))).toMatchObject({ source: "Postman", collection: { name: "P" } });
  for (const other of ["", "hello", "a: b: c", "[]", "{", '{"a":1}', "swagger: 1.2"]) expect(() => parseImport(other)).toThrow(/Postman collection|OpenAPI/);
  const bomb = `a: &a [x,x,x,x,x,x,x,x,x]\n${"bcdefghi".split("").map((c, i) => `${c}: &${c} [${Array(9).fill(`*${"abcdefgh"[i]}`)}]`).join("\n")}`;
  expect(() => parseImport(bomb)).toThrow(/OpenAPI/);
});
