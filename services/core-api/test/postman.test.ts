import { expect, test } from "vitest";
import { parsePostman } from "../src/collections/postman.js";

const SCHEMA = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";
const file = (item: unknown[], over: object = {}) => ({ info: { name: "Shop", schema: SCHEMA }, item, ...over });
const one = (request: unknown, over: object = {}) => parsePostman(file([{ name: "R", request }], over));
const contentOf = (request: unknown, over: object = {}) => one(request, over).requests[0]!.content;
const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });

test("reads folders, nested requests and the description", () => {
  const parsed = parsePostman(
    file([{ name: "Admin", item: [{ name: "Refunds", item: [{ name: "List", request: { method: "get", url: "https://x.test/r" } }] }] }, { name: " ", request: "https://x.test" }], {
      info: { name: "Shop", schema: SCHEMA, description: { content: "All of it" } },
    }),
  );
  expect(parsed).toMatchObject({
    name: "Shop",
    description: "All of it",
    folders: [{ name: "Admin", requests: [], folders: [{ name: "Refunds", requests: [{ name: "List", content: { method: "GET", url: "https://x.test/r" } }] }] }],
    requests: [{ name: "Untitled", content: { method: "GET", url: "https://x.test" } }],
    warnings: [],
  });
});

test("query parameters keep their order and switched-off state", () => {
  const url = {
    raw: "{{base}}/a?x=1&flag#top",
    query: [{ key: "x", value: "1" }, { key: "off", value: "2", disabled: true }, { key: "flag", value: null }],
  };
  expect(contentOf({ url })).toMatchObject({ url: "{{base}}/a?x=1&flag#top", params: [row("x", "1"), row("off", "2", false), row("flag", "")] });
  expect(contentOf({ url: "https://x.test/?a=1" })).toMatchObject({ params: [row("a", "1")] });
});

test("a URL without its raw form is put together from its parts", () => {
  expect(contentOf({ url: { protocol: "https", host: ["api", "x", "test"], port: "81", path: ["v1", "a"], query: [{ key: "q", value: "1" }] } }).url).toBe("https://api.x.test:81/v1/a?q=1");
});

test("path variables become their value, or a variable when they have none", () => {
  const url = { raw: "https://x.test:8080/users/:id/posts/:postId/:other", variable: [{ key: "id", value: "42" }, { key: "postId", value: "" }] };
  expect(contentOf({ url }).url).toBe("https://x.test:8080/users/42/posts/{{postId}}/{{other}}");
});

test("headers come as a list or as text", () => {
  expect(contentOf({ url: "x", header: [{ key: "A", value: "1" }, { key: "B", value: "2", disabled: true }] }).headers).toEqual([row("A", "1"), row("B", "2", false)]);
  expect(contentOf({ url: "x", header: "A: 1\nB: 2:3" }).headers).toEqual([row("A", "1"), row("B", "2:3")]);
});

test("auth is read in both file versions and inherited from the nearest parent", () => {
  const v21 = (token: string) => ({ type: "bearer", bearer: [{ key: "token", value: token, type: "string" }] });
  const parsed = parsePostman(
    file(
      [
        { name: "own", request: { url: "x", auth: { type: "basic", basic: { username: "u", password: "p" } } } },
        { name: "none", request: { url: "x", auth: { type: "noauth" } } },
        { name: "top", request: { url: "x" } },
        { name: "F", auth: v21("folder"), item: [{ name: "in folder", request: { url: "x", auth: null } }] },
        { name: "key", request: { url: "x", auth: { type: "apikey", apikey: [{ key: "key", value: "X-Key" }, { key: "value", value: "v" }, { key: "in", value: "query" }] } } },
      ],
      { auth: v21("{{token}}") },
    ),
  );
  const auth = Object.fromEntries([...parsed.requests, ...parsed.folders[0]!.requests].map((r) => [r.name, r.content.auth]));
  expect(auth).toEqual({
    own: { type: "basic", username: "u", password: "p" },
    none: { type: "none" },
    top: { type: "bearer", token: "{{token}}" },
    "in folder": { type: "bearer", token: "folder" },
    key: { type: "apikey", key: "X-Key", value: "v", in: "query" },
  });
});

test("reads JSON, text, form and GraphQL bodies", () => {
  const body = (b: object, header: unknown[] = []) => contentOf({ method: "POST", url: "x", body: b, header });
  expect(body({ mode: "raw", raw: "{}", options: { raw: { language: "json" } } }).body).toEqual({ type: "json", content: "{}" });
  expect(body({ mode: "raw", raw: "{}" }, [{ key: "content-type", value: "application/json" }]).body).toEqual({ type: "json", content: "{}" });
  expect(body({ mode: "raw", raw: "hi" }).body).toEqual({ type: "raw", content: "hi" });
  expect(body({ mode: "raw", raw: "<a/>", options: { raw: { language: "xml" } } })).toMatchObject({ body: { type: "raw", content: "<a/>" }, headers: [row("Content-Type", "application/xml")] });
  expect(body({ mode: "urlencoded", urlencoded: [{ key: "a", value: "1" }, { key: "b", value: "2", disabled: true }] }).body).toEqual({ type: "urlencoded", fields: [row("a", "1"), row("b", "2", false)] });
  const graphql = body({ mode: "graphql", graphql: { query: "{ a }", variables: '{"n":1}' } }).body;
  expect(graphql.type === "json" && JSON.parse(graphql.content)).toEqual({ query: "{ a }", variables: { n: 1 } });
  expect(body({ mode: "raw", raw: "x", disabled: true }).body).toEqual({ type: "none" });
});

test("names the requests that lost something", () => {
  const parsed = parsePostman(
    file(
      [
        { name: "Upload", request: { method: "POST", url: "x", body: { mode: "formdata", formdata: [{ key: "f", type: "file", src: "/a.png" }] } } },
        { name: "OAuth", request: { url: "x", auth: { type: "oauth2" } } },
        { name: "Scripted", event: [{ listen: "test", script: { exec: ["pm.test()"] } }], request: { url: "x" } },
        { name: "Empty script", event: [{ listen: "test", script: { exec: [""] } }], request: { url: "x" } },
        { name: "Odd", request: { method: "PROPFIND", url: "x" } },
        { name: "Dynamic", request: { url: "x/{{$guid}}" } },
        { name: "Typed", request: { url: "x", auth: { type: "bearer", bearer: { token: "abc" } } } },
      ],
    ),
  );
  expect(parsed.requests.map((r) => r.name)).not.toContain("Odd");
  const lost = Object.fromEntries(parsed.warnings.map((w) => [w.requests.join(), w.message]));
  expect(lost).toEqual({
    Upload: expect.stringContaining("Choose the files"),
    OAuth: expect.stringContaining("oauth2"),
    Scripted: expect.stringContaining("scripts"),
    Odd: expect.stringContaining("PROPFIND"),
    Dynamic: expect.stringContaining("{{$"),
    Typed: expect.stringContaining("credentials"),
  });
});

test("reads collection variables", () => {
  expect(one("x", { variable: [{ key: "base", value: "https://x.test" }, { key: "n", value: 5 }, { key: "s", value: "z", type: "secret" }, { key: "bad key", value: "1" }, { key: "base", value: "again" }] })).toMatchObject({
    variables: [
      { key: "base", value: "again", isSecret: false },
      { key: "n", value: "5", isSecret: false },
      { key: "s", value: "z", isSecret: true },
    ],
    warnings: [{ message: expect.stringContaining("bad key") }],
  });
});

test("folders below the tenth level are merged into it", () => {
  let item: object = { name: "Deep", request: { url: "x" } };
  for (let level = 12; level >= 1; level--) item = { name: `L${level}`, item: [item] };
  let { folders, requests, warnings } = parsePostman(file([item])) as any;
  let depth = 0;
  while (folders.length) {
    depth++;
    ({ folders, requests } = folders[0]);
  }
  expect(depth).toBe(10);
  expect(requests[0].name).toBe("Deep");
  expect(warnings[0].message).toMatch(/10/);
});

test("explains files it cannot read", () => {
  expect(() => parsePostman({ info: { name: "Old", schema: "https://schema.getpostman.com/json/collection/v1.0.0/" }, item: [] })).toThrow(/v2\.1/);
  expect(() => parsePostman({ name: "Env", values: [], _postman_variable_scope: "environment" })).toThrow(/environment/);
  for (const other of [{ openapi: "3.0.0" }, [], null, "x", { info: { name: "X", schema: SCHEMA } }]) expect(() => parsePostman(other)).toThrow(/Postman collection/);
});

test("reads form-data and file bodies", () => {
  const formdata = [
    { key: "a", value: "1", type: "text" },
    { key: "f", type: "file", src: "/Users/asha/a.png", disabled: true },
    { key: "g", type: "file", src: ["C:\\docs\\b.pdf", "c.pdf"] },
    { key: "h", type: "file", src: [] },
  ];
  const field = (key: string, value: string, isFile: boolean, enabled = true) => ({ key, value, enabled, isFile });
  expect(contentOf({ method: "POST", url: "x", body: { mode: "formdata", formdata } }).body).toEqual({
    type: "form-data",
    fields: [field("a", "1", false), field("f", "a.png", true, false), field("g", "b.pdf", true), field("g", "c.pdf", true), field("h", "", true)],
  });
  expect(contentOf({ method: "POST", url: "x", body: { mode: "file", file: { src: "/tmp/x.bin" } } }).body).toEqual({ type: "binary", fileName: "x.bin" });
  const typed = one({ method: "POST", url: "x", body: { mode: "formdata", formdata: [{ key: "a", value: "{}", contentType: "application/json" }] } });
  expect(typed.warnings).toEqual([{ message: expect.stringContaining("content type"), requests: ["R"] }]);
});
