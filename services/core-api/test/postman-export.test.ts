import { expect, test } from "vitest";
import type { RequestContent } from "../src/collections/content.js";
import { toPostman } from "../src/collections/postman-export.js";
import { parsePostman } from "../src/collections/postman.js";

const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });
const content = (over: Partial<RequestContent> = {}): RequestContent => ({
  method: "GET", url: "https://x.test/a", params: [], headers: [], auth: { type: "none" }, body: { type: "none" }, ...over,
});
const exported = (c: RequestContent) => toPostman({ name: "Shop", description: null, folders: [], requests: [{ name: "R", content: c }] });
const requestOf = (c: RequestContent) => (exported(c).item[0] as any).request;

test("folders, their order and the description survive an export and import", () => {
  const shop = {
    name: "Shop",
    description: "All of it",
    folders: [{ name: "Admin", folders: [{ name: "Refunds", folders: [], requests: [{ name: "List", content: content() }] }], requests: [] }, { name: "Empty", folders: [], requests: [] }],
    requests: [{ name: "Top", content: content({ method: "DELETE" }) }],
  };
  const file = JSON.parse(JSON.stringify(toPostman(shop)));
  expect(file.info.schema).toBe("https://schema.getpostman.com/json/collection/v2.1.0/collection.json");
  expect(parsePostman(file)).toEqual({ ...shop, variables: [], warnings: [] });
});

test.each<[string, Partial<RequestContent>]>([
  ["parameters and headers", { url: "{{base}}/a?x=1&y={{y}}#top", params: [row("x", "1"), row("off", "2", false), row("y", "{{y}}")], headers: [row("A", "1"), row("B", "2", false)] }],
  ["a port and a path that looks like a path variable", { url: "http://api.x.test:8080/users/:id/a:b/" }],
  ["an empty URL", { url: "" }],
  ["bearer auth", { auth: { type: "bearer", token: "{{t}}" } }],
  ["basic auth", { auth: { type: "basic", username: "u", password: "{{p}}" } }],
  ["an API key", { auth: { type: "apikey", key: "X-Key", value: "{{k}}", in: "query" } }],
  ["JSON", { method: "POST", body: { type: "json", content: '{"a": {{n}}}' } }],
  ["text", { method: "POST", body: { type: "raw", content: "<a/>" }, headers: [row("Content-Type", "application/xml")] }],
  ["a form", { method: "POST", body: { type: "urlencoded", fields: [row("a", "1"), row("b", "é", false)] } }],
  ["form-data with a file", { method: "POST", body: { type: "form-data", fields: [{ ...row("a", "1"), isFile: false }, { ...row("f", "a.png", false), isFile: true }] } }],
  ["a file as the body", { method: "PUT", body: { type: "binary", fileName: "a.png" } }],
])("%s survive an export and import", (_what, over) => {
  const original = content(over);
  expect(parsePostman(JSON.parse(JSON.stringify(exported(original)))).requests[0]!.content).toEqual(original);
});

test("the URL is split up the way Postman expects it", () => {
  const url = "https://api.x.test:8080/v1/:id?q=1&flag#top";
  expect(requestOf(content({ url, params: [row("q", "1"), row("flag", "")] })).url).toEqual({
    raw: url,
    protocol: "https",
    host: ["api", "x", "test"],
    port: "8080",
    path: ["v1", ":id"],
    query: [{ key: "q", value: "1" }, { key: "flag", value: null }],
    hash: "top",
    // Otherwise Postman would replace ":id" with nothing.
    variable: [{ key: "id", value: ":id" }],
  });
  expect(requestOf(content({ url: "{{base.url}}/a" })).url).toMatchObject({ host: ["{{base.url}}"], path: ["a"] });
});
