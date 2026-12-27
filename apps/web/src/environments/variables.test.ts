import type { Environment } from "../lib/api";
import { initialTabs } from "../requests/tabs";
import { activeVariables, usedVariables } from "./variables";

const env = (id: number, scope: Environment["scope"], vars: Record<string, string | null>): Environment => ({
  id, name: `${scope}-${id}`, scope, teamId: null, teamName: null, canEdit: true,
  variables: Object.entries(vars).map(([key, value], i) => ({ id: i, key, value, isSecret: value === null })),
});
const draft = initialTabs().tabs[0]!;

test("personal wins over team, team over global, and only chosen environments count", () => {
  const all = [env(1, "personal", { a: "p" }), env(2, "team", { a: "t", b: null }), env(3, "global", { a: "g", b: "g", c: "g" }), env(4, "team", { z: "no" })];
  const found = activeVariables(all, { personalId: 1, teamId: 2 });
  expect([...found].map(([k, v]) => [k, v.value, v.environment.name])).toEqual([
    ["a", "p", "personal-1"], ["b", null, "team-2"], ["c", "g", "global-3"],
  ]);
  expect(activeVariables(all, { personalId: null, teamId: null }).get("a")!.value).toBe("g");
});

test("lists each variable a request uses once, in the parts that will be sent", () => {
  const used = usedVariables({
    ...draft,
    url: "{{host}}/{{ id }}?x={{host}}",
    headers: [{ key: "A", value: "{{on}}", enabled: true }, { key: "B", value: "{{off}}", enabled: false }],
    auth: { ...draft.auth, type: "bearer", token: "{{token}}", password: "{{unused}}" },
    body: { ...draft.body, type: "json", content: '{"a":{{n}}}' },
  });
  expect(used).toEqual(["host", "id", "on", "token", "n"]);
});

test("finds variables in form-data, but not in file names", () => {
  const row = (value: string, isFile: boolean) => ({ key: "k", value, enabled: true, isFile });
  expect(usedVariables({ ...draft, body: { ...draft.body, type: "form-data", form: [row("{{a}}", false), row("{{b}}.png", true)] } })).toEqual(["a"]);
});
