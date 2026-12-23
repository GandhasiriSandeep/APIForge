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
  const { id, saved, alone, live, ...expected } = edited;
  expect(fromContent(toContent(edited))).toEqual(expected);
});

test("only the chosen auth and body are saved", () => {
  const content = toContent({ ...draft, auth: { ...draft.auth, password: "old" }, body: { ...draft.body, content: "old" } });
  expect(JSON.stringify(content)).not.toContain("old");
});

test("files are saved by name, and come back without their contents", () => {
  const file = new File(["x"], "a.png");
  const form = [{ key: "f", value: "a.png", enabled: true, isFile: true, file }];
  const content = toContent({ ...draft, body: { ...draft.body, type: "form-data", form } });
  expect(content.body).toEqual({ type: "form-data", fields: [{ key: "f", value: "a.png", enabled: true, isFile: true }] });
  expect(fromContent(content).body).toMatchObject({ type: "form-data", form: [{ key: "f", value: "a.png", enabled: true, isFile: true }] });
  const binary = toContent({ ...draft, body: { ...draft.body, type: "binary", file, fileName: "a.png" } });
  expect(binary.body).toEqual({ type: "binary", fileName: "a.png" });
  expect(fromContent(binary).body).toMatchObject({ type: "binary", fileName: "a.png" });
});

test("a gRPC request is saved with its method, message and .proto files", () => {
  const grpc = { service: "a.S", method: "M", protos: [{ name: "a.proto", content: "x" }] };
  const edited = { ...draft, method: "GRPC" as const, url: "h:443", grpc, body: { ...draft.body, content: "{}" } };
  const content = toContent(edited);
  expect(content).toMatchObject({ method: "GRPC", params: [], body: { type: "json", content: "{}" }, grpc });
  expect(toContent(fromContent(content))).toEqual(content);
  expect(toContent({ ...edited, method: "GET" })).not.toHaveProperty("grpc");
});
