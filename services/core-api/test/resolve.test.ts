import { expect, test } from "vitest";
import type { RunRequest } from "../src/runs/compose.js";
import { resolveVariables, type Variable } from "../src/runs/resolve.js";

const vars = (...list: [string, string, boolean?][]) =>
  new Map<string, Variable>(list.map(([key, value, isSecret = false]) => [key, { key, value, isSecret, environmentId: 1 }]));
const base: RunRequest = {
  method: "GET", url: "https://x.test", headers: [], auth: { type: "none" }, body: { type: "none" }, environments: { personalId: null, teamId: null },
};

test("fills variables everywhere in a request", () => {
  const { request } = resolveVariables(
    {
      ...base,
      url: "{{host}}/a?t={{ v }}",
      headers: [{ key: "X-{{v}}", value: "{{v}}{{v}}" }],
      auth: { type: "basic", username: "{{v}}", password: "p" },
      body: { type: "urlencoded", fields: [{ key: "{{v}}", value: "{{v}}" }] },
    },
    vars(["host", "https://h"], ["v", "1"]),
  );
  expect(request).toMatchObject({
    url: "https://h/a?t=1",
    headers: [{ key: "X-1", value: "11" }],
    auth: { username: "1", password: "p" },
    body: { fields: [{ key: "1", value: "1" }] },
  });
});

test("a value may use other variables", () => {
  const { request } = resolveVariables({ ...base, url: "{{base}}/x" }, vars(["base", "https://{{host}}"], ["host", "h.test"]));
  expect(request.url).toBe("https://h.test/x");
});

test("names every variable that has no value", () => {
  expect(() => resolveVariables({ ...base, url: "{{a}}/{{b}}/{{a}}", headers: [{ key: "K", value: "{{c}}" }] }, vars(["b", "1"]))).toThrow(/: a, c\./);
});

test("a variable that leads back to itself is an error", () => {
  expect(() => resolveVariables({ ...base, url: "{{a}}" }, vars(["a", "{{b}}"], ["b", "{{a}}"]))).toThrow(/refers to itself/);
});

test("braces in a body that match no variable are sent as they are", () => {
  const { request } = resolveVariables({ ...base, body: { type: "json", content: '{"tpl":"Hi {{name}}","id":{{id}}}' } }, vars(["id", "7"]));
  expect(request.body).toEqual({ type: "json", content: '{"tpl":"Hi {{name}}","id":7}' });
});

test("replacement text is taken literally", () => {
  expect(resolveVariables({ ...base, url: "x/{{a}}" }, vars(["a", "$&$1"])).request.url).toBe("x/$&$1");
});

test("reports used secrets and hides their values", () => {
  const { usedSecrets, mask } = resolveVariables(
    { ...base, url: "https://x.test?k={{key}}&p={{plain}}" },
    vars(["key", "s3 cr/t", true], ["plain", "p"], ["unused", "u", true]),
  );
  expect(usedSecrets.map((s) => s.key)).toEqual(["key"]);
  expect(mask("a s3 cr/t b s3%20cr%2Ft c s3%20cr/t")).toBe("a •••••••• b •••••••• c ••••••••");
  expect(mask("p")).toBe("p");
});

test("fills variables in form-data, but not in files", () => {
  const file = { name: "{{v}}", type: "", data: "e3t2fX0=" };
  const { request } = resolveVariables({ ...base, body: { type: "form-data", fields: [{ key: "{{v}}", value: "{{v}}" }, { key: "{{v}}", file }] } }, vars(["v", "1"]));
  expect(request.body).toEqual({ type: "form-data", fields: [{ key: "1", value: "1" }, { key: "1", file }] });
});
