import { fromRunRequest, toRunRequest } from "./run-request";
import { initialTabs } from "./tabs";

const none = { personalId: null, teamId: null };
const draft = initialTabs().tabs[0]!;
const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });

test("sends only enabled rows that have a key", async () => {
  const { headers } = await toRunRequest({ ...draft, headers: [row("A", "1"), row("B", "2", false), row("", "x")] }, none);
  expect(headers).toEqual([{ key: "A", value: "1" }]);
});

test("sends only the chosen body and auth, not leftovers from other types", async () => {
  const edited = {
    ...draft,
    body: { ...draft.body, type: "urlencoded" as const, content: "{old}", fields: [row("a", "1"), row("b", "2", false)] },
    auth: { ...draft.auth, type: "bearer" as const, token: "t", password: "old" },
  };
  expect(await toRunRequest(edited, none)).toMatchObject({
    body: { type: "urlencoded", fields: [{ key: "a", value: "1" }] },
    auth: { type: "bearer", token: "t" },
  });
  expect(JSON.stringify(await toRunRequest(edited, none))).not.toContain("old");
  expect((await toRunRequest({ ...edited, body: { ...edited.body, type: "json" } }, none)).body).toEqual({ type: "json", content: "{old}" });
});

test("an API key without a name is left out", async () => {
  expect((await toRunRequest({ ...draft, auth: { ...draft.auth, type: "apikey", value: "v" } }, none)).auth).toEqual({ type: "none" });
});

const png = new File([new Uint8Array([0, 255])], "a.png", { type: "image/png" });
const withForm = (...form: object[]) => ({ ...draft, body: { ...draft.body, type: "form-data" as const, form: form as typeof draft.body.form } });
const formRow = (key: string, value: string, over: object = {}) => ({ key, value, enabled: true, isFile: false, ...over });

test("files are sent with their contents", async () => {
  const upload = { name: "a.png", type: "image/png", data: "AP8=" };
  const edited = withForm(formRow("n", "1"), formRow("off", "x", { enabled: false, isFile: true }), formRow("f", "a.png", { isFile: true, file: png }));
  expect((await toRunRequest(edited, none)).body).toEqual({ type: "form-data", fields: [{ key: "n", value: "1" }, { key: "f", file: upload }] });
  expect((await toRunRequest({ ...draft, body: { ...draft.body, type: "binary", file: png, fileName: "a.png" } }, none)).body).toEqual({ type: "binary", file: upload });
});

test("a file that is missing or too large is refused before anything is sent", async () => {
  await expect(toRunRequest(withForm(formRow("f", "a.png", { isFile: true })), none)).rejects.toThrow(/Choose the file a\.png/);
  await expect(toRunRequest(withForm(formRow("f", "", { isFile: true })), none)).rejects.toThrow(/Choose a file/);
  await expect(toRunRequest({ ...draft, body: { ...draft.body, type: "binary" } }, none)).rejects.toThrow(/Choose a file/);
  const half = new File([new Uint8Array(5_000_001)], "half");
  await expect(toRunRequest(withForm(formRow("a", "half", { isFile: true, file: half }), formRow("b", "half", { isFile: true, file: half })), none)).rejects.toThrow(/10 MB/);
});

test("a past upload comes back with the names of its files", () => {
  const request = { method: "POST" as const, url: "x", headers: [], auth: { type: "none" as const } };
  const file = { name: "a.png", type: "image/png" };
  expect(fromRunRequest({ ...request, body: { type: "form-data", fields: [{ key: "n", value: "1" }, { key: "f", file }] } }).body).toMatchObject({
    type: "form-data",
    form: [formRow("n", "1"), formRow("f", "a.png", { isFile: true })],
  });
  expect(fromRunRequest({ ...request, body: { type: "binary", file } }).body).toMatchObject({ type: "binary", fileName: "a.png" });
});
