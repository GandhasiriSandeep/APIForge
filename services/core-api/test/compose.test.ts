import { expect, test } from "vitest";
import { compose, type RunRequest } from "../src/runs/compose.js";

const base: RunRequest = { method: "POST", url: "https://x.test/a", headers: [], auth: { type: "none" }, body: { type: "none" },
  environments: { personalId: null, teamId: null } };
const h = (key: string, value: string) => ({ key, value });

test("a plain request passes through unchanged", () => {
  expect(compose({ ...base, headers: [h("A", "1"), h("A", "2")] })).toEqual({
    method: "POST", url: "https://x.test/a", headers: [h("A", "1"), h("A", "2")],
  });
});

test("each body type sets its content type", () => {
  expect(compose({ ...base, body: { type: "json", content: "{}" } })).toMatchObject({ headers: [h("Content-Type", "application/json")], body: "{}" });
  expect(compose({ ...base, body: { type: "raw", content: "hi" } })).toMatchObject({ headers: [h("Content-Type", "text/plain")], body: "hi" });
  expect(compose({ ...base, body: { type: "urlencoded", fields: [h("a b", "1&2"), h("c", "é")] } })).toMatchObject({
    headers: [h("Content-Type", "application/x-www-form-urlencoded")], body: "a+b=1%262&c=%C3%A9",
  });
});

test("a typed content type wins", () => {
  const headers = [h("content-type", "application/vnd.api+json")];
  expect(compose({ ...base, headers, body: { type: "json", content: "{}" } }).headers).toEqual(headers);
});

test("bearer and basic auth become an Authorization header", () => {
  expect(compose({ ...base, auth: { type: "bearer", token: "t" } }).headers).toEqual([h("Authorization", "Bearer t")]);
  expect(compose({ ...base, auth: { type: "basic", username: "asha", password: "pä:ss" } }).headers).toEqual([
    h("Authorization", `Basic ${Buffer.from("asha:pä:ss").toString("base64")}`),
  ]);
});

test("a typed Authorization header wins", () => {
  const headers = [h("authorization", "Custom x")];
  expect(compose({ ...base, headers, auth: { type: "bearer", token: "t" } }).headers).toEqual(headers);
});

test("an API key goes in a header or in the query string", () => {
  const key = { type: "apikey", key: "api key", value: "a&b" } as const;
  expect(compose({ ...base, auth: { ...key, key: "X-Key", in: "header" } }).headers).toEqual([h("X-Key", "a&b")]);
  expect(compose({ ...base, auth: { ...key, in: "query" } }).url).toBe("https://x.test/a?api%20key=a%26b");
  expect(compose({ ...base, url: "https://x.test/a?p=1#top", auth: { ...key, in: "query" } }).url).toBe("https://x.test/a?p=1&api%20key=a%26b#top");
});

const file = (name: string, type: string, text: string) => ({ name, type, data: Buffer.from(text).toString("base64") });

test("form-data carries text and files", async () => {
  const wire = compose({
    ...base,
    // Without a boundary this header would make the body unreadable.
    headers: [h("content-type", "multipart/form-data"), h("A", "1")],
    body: { type: "form-data", fields: [h("note", "é\n2"), { key: 'a"b', file: file('my "new"\r\nphoto.png', "image/png", "\u0000PNG") }, { key: "raw", file: file("x", "", "y") }] },
  });
  expect(wire.bodyEncoding).toBe("base64");
  expect(wire.headers).toEqual([h("A", "1"), h("Content-Type", expect.stringMatching(/^multipart\/form-data; boundary=\S+$/) as unknown as string)]);
  const bytes = Buffer.from(wire.body!, "base64");
  expect(bytes.toString()).toContain('name="a%22b"; filename="my %22new%22%0D%0Aphoto.png"\r\nContent-Type: image/png\r\n\r\n\u0000PNG\r\n');
  const form = await new Response(bytes, { headers: { "content-type": wire.headers[1]!.value } }).formData();
  expect(form.get("note")).toBe("é\n2");
  const raw = form.get("raw") as File;
  expect([raw.name, raw.type, await raw.text()]).toEqual(["x", "application/octet-stream", "y"]);
});

test("a file can be the whole body", () => {
  const body = { type: "binary", file: file("a.png", "image/png", "PNG") } as const;
  expect(compose({ ...base, body })).toMatchObject({ headers: [h("Content-Type", "image/png")], body: "UE5H", bodyEncoding: "base64" });
  expect(compose({ ...base, headers: [h("Content-Type", "x/y")], body }).headers).toEqual([h("Content-Type", "x/y")]);
});
