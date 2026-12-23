import { toRunRequest } from "./run-request";
import { initialTabs } from "./tabs";

const none = { personalId: null, teamId: null };
const draft = initialTabs().tabs[0]!;
const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });

test("sends only enabled rows that have a key", () => {
  const { headers } = toRunRequest({ ...draft, headers: [row("A", "1"), row("B", "2", false), row("", "x")] }, none);
  expect(headers).toEqual([{ key: "A", value: "1" }]);
});

test("sends only the chosen body and auth, not leftovers from other types", () => {
  const edited = {
    ...draft,
    body: { type: "urlencoded" as const, content: "{old}", fields: [row("a", "1"), row("b", "2", false)] },
    auth: { ...draft.auth, type: "bearer" as const, token: "t", password: "old" },
  };
  expect(toRunRequest(edited, none)).toMatchObject({
    body: { type: "urlencoded", fields: [{ key: "a", value: "1" }] },
    auth: { type: "bearer", token: "t" },
  });
  expect(JSON.stringify(toRunRequest(edited, none))).not.toContain("old");
  expect(toRunRequest({ ...edited, body: { ...edited.body, type: "json" } }, none).body).toEqual({ type: "json", content: "{old}" });
});

test("an API key without a name is left out", () => {
  expect(toRunRequest({ ...draft, auth: { ...draft.auth, type: "apikey", value: "v" } }, none).auth).toEqual({ type: "none" });
});
