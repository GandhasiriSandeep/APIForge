import { initialTabs } from "../requests/tabs";
import { fromContent, toContent } from "./content";

const draft = initialTabs().tabs[0]!;
const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });

test("a request survives being saved and opened again, switched-off rows included", () => {
  const edited = {
    ...draft,
    method: "POST" as const,
    url: "/a?x=1",
    params: [row("x", "1"), row("y", "2", false)],
    headers: [row("H", "1", false)],
    auth: { ...draft.auth, type: "basic" as const, username: "u", password: "p" },
    body: { ...draft.body, type: "urlencoded" as const, fields: [row("f", "1", false)] },
  };
  const { id, saved, ...expected } = edited;
  expect(fromContent(toContent(edited))).toEqual(expected);
});

test("only the chosen auth and body are saved", () => {
  const content = toContent({ ...draft, auth: { ...draft.auth, password: "old" }, body: { ...draft.body, content: "old" } });
  expect(JSON.stringify(content)).not.toContain("old");
});
