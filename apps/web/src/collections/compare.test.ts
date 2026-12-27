import type { RequestContent } from "../lib/api";
import { compare } from "./compare";

const base: RequestContent = { method: "GET", url: "/a", params: [], headers: [], auth: { type: "none" }, body: { type: "none" } };
const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });
const text = (a: RequestContent, b: RequestContent) => compare(a, b).map((l) => ({ same: "  ", added: "+ ", removed: "- " })[l.change] + l.text);

test("identical versions have no changed lines", () => {
  expect(compare(base, base).every((l) => l.change === "same")).toBe(true);
});

test("shows what changed in the request line, rows and body", () => {
  const before = { ...base, headers: [row("A", "1"), row("B", "2")], body: { type: "json" as const, content: '{"a":1,"b":2}' } };
  const after = { ...before, method: "POST" as const, headers: [row("A", "1"), row("B", "2", false)], body: { type: "json" as const, content: '{"a":1,"b":3}' } };
  expect(text(before, after)).toEqual([
    "- GET /a", "+ POST /a",
    "  Header A: 1", "- Header B: 2", "+ Header B: 2 (off)",
    "  Body: JSON", "  {", '    "a": 1,', '-   "b": 2', '+   "b": 3', "  }",
  ]);
});

test("formatting alone is not a change in a JSON body", () => {
  const json = (content: string) => ({ ...base, body: { type: "json" as const, content } });
  expect(compare(json('{"a":1}'), json('{\n "a": 1 }')).every((l) => l.change === "same")).toBe(true);
});

test("a switched-off parameter is listed, one in the URL is not repeated", () => {
  expect(text(base, { ...base, url: "/a?x=1", params: [row("x", "1"), row("y", "2", false)] })).toEqual(["- GET /a", "+ GET /a?x=1", "+ Parameter y: 2 (off)"]);
});

test("a changed credential shows up without its value, a variable is shown", () => {
  const auth = (token: string) => ({ ...base, auth: { type: "bearer" as const, token } });
  expect(text(auth("one"), auth("two"))).toEqual(["  GET /a", "- Bearer token: ••••••••", "+ Bearer token: ••••••••"]);
  expect(text(auth("one"), auth("{{token}}"))).toContain("+ Bearer token: {{token}}");
});

test("shows form-data and files by name", () => {
  const field = (key: string, value: string, isFile: boolean) => ({ key, value, enabled: true, isFile });
  const before = { ...base, body: { type: "form-data" as const, fields: [field("a", "1", false), field("f", "a.png", true)] } };
  expect(compare(before, { ...base, body: { type: "binary" as const, fileName: "b.png" } }).slice(1)).toEqual([
    { change: "removed", text: "Body: form-data" },
    { change: "removed", text: "Field a: 1" },
    { change: "removed", text: "File f: a.png" },
    { change: "added", text: "Body: file b.png" },
  ]);
});

test("shows what changed in a gRPC request", () => {
  const grpc = (method: string, content: string) => ({
    ...base, method: "GRPC" as const, url: "h:443", headers: [row("x-a", "1")],
    grpc: { service: "a.S", method, protos: [{ name: "a.proto", content }] },
  });
  expect(text(grpc("Get", "v1"), grpc("Put", "v2"))).toEqual([
    "  GRPC h:443", "- Method: a.S/Get", "+ Method: a.S/Put", "  Metadata x-a: 1", "- Proto file a.proto", "+ Proto file a.proto (contents changed)",
  ]);
});
