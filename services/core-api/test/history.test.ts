import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import mysql, { type Pool } from "mysql2/promise";
import { pino } from "pino";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { createDevAuth } from "../src/auth/dev.js";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.js";
import { createSecretBox } from "../src/environments/secret-box.js";
import { deleteExpired } from "../src/history/history.js";
import { createTestDatabase } from "./db.js";

const dev = createDevAuth();
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
let runner: Server;
let reply: (sent: any) => object;
type Client = Awaited<ReturnType<typeof signIn>>;
let asha: Client, ben: Client;

const base = { method: "GET", url: "https://x.test/", headers: [], auth: { type: "none" }, body: { type: "none" } };
const answer = (over: object = {}) => ({
  outcome: "response", status: 200, statusText: "OK", headers: [], body: { encoding: "utf8", data: "hi" },
  truncated: false, sizeBytes: 2, timeMs: 5, url: "https://x.test/", redirects: 0, ...over,
});

async function signIn(name: string) {
  const token = await dev.issue({ ssoId: name, email: `${name}@example.com`, displayName: name });
  const call = (method: "get" | "post" | "delete", path: string, body?: object) =>
    request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`).send(body);
  return {
    call,
    run: (over: object = {}) => call("post", "/runs", { ...base, ...over }),
    list: async (query = "") => (await call("get", `/history${query}`)).body as { entries: any[]; nextBefore: number | null },
    latest: async () => {
      const { entries } = (await call("get", "/history")).body;
      return (await call("get", `/history/${entries[0].id}`)).body;
    },
  };
}

beforeAll(async () => {
  db = await createTestDatabase();
  await migrate(db.url, MIGRATIONS_DIR);
  pool = mysql.createPool(db.url);
  runner = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    res.setHeader("content-type", "application/json").end(JSON.stringify(reply(JSON.parse(text))));
  }).listen(0, "127.0.0.1");
  await new Promise((r) => runner.once("listening", r));
  app = createApp({
    pool,
    logger: pino({ level: "silent" }),
    verify: dev.verify,
    publicConfig: { authMode: "dev" },
    runnerUrl: `http://127.0.0.1:${(runner.address() as AddressInfo).port}`,
    grpcRunnerUrl: "http://127.0.0.1:1",
    secrets: createSecretBox(Buffer.alloc(32).toString("base64")),
  });
  [asha, ben] = [await signIn("asha"), await signIn("ben")];
});
beforeEach(async () => {
  reply = () => answer();
  await pool.query("DELETE FROM request_history");
  await pool.query("DELETE FROM environments");
});
afterAll(async () => {
  runner.close();
  await pool.end();
  await db.drop();
});

test("a run is kept with its request and response", async () => {
  await asha.run({ method: "POST", url: "https://x.test/a?b=1", headers: [{ key: "X-A", value: "1" }], body: { type: "json", content: "{}" } });
  const { entries, nextBefore } = await asha.list();
  expect(nextBefore).toBeNull();
  expect(entries).toEqual([{ id: expect.any(Number), method: "POST", url: "https://x.test/a?b=1", status: 200, timeMs: 5, executedAt: expect.stringMatching(/Z$/) }]);
  expect((await asha.call("get", `/history/${entries[0].id}`)).body).toEqual({
    ...entries[0],
    request: { method: "POST", url: "https://x.test/a?b=1", headers: [{ key: "X-A", value: "1" }], auth: { type: "none" }, body: { type: "json", content: "{}" } },
    leftOut: [],
    environments: [],
    variables: [],
    result: answer(),
  });
});

test("says which environments and variables were used, without secret values", async () => {
  const created = await asha.call("post", "/environments", { name: "Staging", scope: "personal" });
  const variables = [
    { key: "host", value: "https://x.test", isSecret: false },
    { key: "token", value: 'hun"ter 2', isSecret: true },
    { key: "header", value: "Token {{token}}", isSecret: false },
    { key: "unused", value: "u", isSecret: false },
  ];
  const { id } = created.body;
  const token = await dev.issue({ ssoId: "asha", email: "asha@example.com", displayName: "asha" });
  await request(app).put(`/api/v1/environments/${id}`).set("Authorization", `Bearer ${token}`).send({ name: "Staging", variables }).expect(200);

  // A target that repeats what it was sent, in every form it can take.
  reply = (sent) => answer({
    url: sent.url,
    headers: [{ key: "X-Echo", value: sent.headers[0].value }],
    body: { encoding: "utf8", data: JSON.stringify(sent) + new URLSearchParams({ t: 'hun"ter 2' }) },
  });
  const live = await asha.run({
    url: "{{host}}/?t={{token}}",
    headers: [{ key: "X-T", value: "{{header}}" }],
    auth: { type: "basic", username: "asha", password: "{{token}}" },
    environments: { personalId: id },
  });
  expect(live.body.body.data).toContain("hun"); // Only the stored copy is masked.

  const entry = await asha.latest();
  expect(entry).toMatchObject({
    url: "https://x.test/?t=••••••••",
    request: { url: "{{host}}/?t={{token}}", auth: { type: "basic", username: "asha", password: "{{token}}" } },
    environments: [{ scope: "personal", name: "Staging" }],
    variables: [
      { key: "header", value: "Token ••••••••" },
      { key: "host", value: "https://x.test" },
      { key: "token", value: null },
    ],
  });
  const [rows] = await pool.query("SELECT * FROM request_history");
  const stored = JSON.stringify(rows);
  for (const form of ["hun", Buffer.from('asha:hun"ter 2').toString("base64")]) expect(stored).not.toContain(form);

  await asha.call("delete", `/environments/${id}`);
  expect((await asha.latest()).environments).toEqual([{ scope: "personal", name: "Staging" }]);
});

test("credentials typed into a request are not kept", async () => {
  reply = (sent) => answer({ body: { encoding: "utf8", data: JSON.stringify(sent) }, url: sent.url });
  const typed: object[] = [
    { auth: { type: "bearer", token: "s3cret" } },
    { auth: { type: "basic", username: "u", password: "s3cret" } },
    { auth: { type: "apikey", key: "k", value: "s3cret", in: "query" } },
    { headers: [{ key: "authorization", value: "Bearer s3cret" }] },
    { headers: [{ key: "X-Api-Key", value: "s3cret" }] },
  ];
  for (const over of typed) {
    await asha.run(over);
    const entry = await asha.latest();
    expect(entry.leftOut).toEqual(["credentials"]);
    expect(JSON.stringify(entry)).not.toContain("s3cret");
    expect(JSON.stringify(entry)).not.toContain(Buffer.from("u:s3cret").toString("base64"));
  }
});

test("a failed run is kept with its reason, one that was never sent is not", async () => {
  reply = () => ({ outcome: "error", code: "dns", message: "No such host", timeMs: 3 });
  await asha.run();
  expect((await asha.list()).entries).toMatchObject([{ status: null, timeMs: 3 }]);
  expect(await asha.latest()).toMatchObject({ result: { outcome: "error", message: "No such host" } });
  await asha.run({ url: "https://{{nope}}" });
  expect((await asha.list()).entries).toHaveLength(1);
});

test("long and binary bodies are not kept in full", async () => {
  // The emoji sits across the cut, which must not leave half a character.
  reply = () => answer({ body: { encoding: "utf8", data: "a".repeat(256 * 1024 - 1) + "😀".repeat(9) } });
  await asha.run({ method: "POST", body: { type: "raw", content: "b".repeat(300_000) } });
  const long = await asha.latest();
  expect(long.result.truncated).toBe(true);
  expect(long.result.body.data.length).toBe(256 * 1024);
  expect(long.request.body).toEqual({ type: "none" });
  expect(long.leftOut).toEqual(["body"]);

  reply = () => answer({ body: { encoding: "base64", data: "AAEC" } });
  await asha.run();
  expect((await asha.latest()).result.body).toEqual({ encoding: "base64", data: "" });
});

test("everyone sees and deletes only their own history", async () => {
  await asha.run();
  await asha.run();
  await ben.run();
  const [first] = (await asha.list()).entries;
  expect((await ben.list()).entries).toHaveLength(1);
  expect((await ben.call("get", `/history/${first.id}`)).status).toBe(404);
  expect((await ben.call("delete", `/history/${first.id}`)).status).toBe(404);

  expect((await asha.call("delete", `/history/${first.id}`)).status).toBe(204);
  expect((await asha.list()).entries).toHaveLength(1);
  expect((await asha.call("delete", "/history")).status).toBe(204);
  expect((await asha.list()).entries).toHaveLength(0);
  expect((await ben.list()).entries).toHaveLength(1);
});

test("the list comes in pages, newest first", async () => {
  await asha.run();
  await pool.query("INSERT INTO request_history (user_id, method, url, request, result) SELECT h.user_id, 'GET', 'https://x.test/', h.request, h.result FROM request_history h JOIN (WITH RECURSIVE n AS (SELECT 1 AS i UNION ALL SELECT i + 1 FROM n WHERE i < 59) SELECT i FROM n) n");
  const first = await asha.list();
  expect(first.entries).toHaveLength(50);
  const second = await asha.list(`?before=${first.nextBefore}`);
  expect(second.entries).toHaveLength(10);
  expect(second.nextBefore).toBeNull();
  const ids = [...first.entries, ...second.entries].map((e) => e.id);
  expect(ids).toEqual([...new Set(ids)].sort((a, b) => b - a));
});

test("entries older than 30 days are hidden at once and then deleted", async () => {
  await asha.run();
  await asha.run();
  const [newest, old] = (await asha.list()).entries;
  await pool.query("UPDATE request_history SET executed_at = NOW() - INTERVAL 30 DAY - INTERVAL 1 MINUTE WHERE id = ?", [old.id]);
  expect((await asha.list()).entries.map((e) => e.id)).toEqual([newest.id]);
  expect((await asha.call("get", `/history/${old.id}`)).status).toBe(404);

  expect(await deleteExpired(pool)).toBe(1);
  const [rows] = await pool.query<any[]>("SELECT id FROM request_history");
  expect(rows).toEqual([{ id: newest.id }]);
});

test("uploaded files are kept by name only", async () => {
  const file = { name: "a.png", type: "image/png", data: Buffer.from("picture").toString("base64") };
  await asha.run({ method: "POST", body: { type: "form-data", fields: [{ key: "n", value: "1" }, { key: "f", file }] } });
  expect(await asha.latest()).toMatchObject({
    leftOut: ["files"],
    request: { body: { type: "form-data", fields: [{ key: "n", value: "1" }, { key: "f", file: { name: "a.png", type: "image/png" } }] } },
  });
  await asha.run({ method: "POST", body: { type: "binary", file } });
  const entry = await asha.latest();
  expect(entry.request.body).toEqual({ type: "binary", file: { name: "a.png", type: "image/png" } });
  expect(JSON.stringify(entry)).not.toContain(file.data);
});

test("files can have up to 10 MB together", async () => {
  const upload = (bytes: number) => ({ method: "POST", body: { type: "binary", file: { name: "f", type: "", data: Buffer.alloc(bytes).toString("base64") } } });
  expect((await asha.run(upload(10_000_000))).status).toBe(200);
  const over = await asha.run(upload(10_000_010));
  expect(over.status).toBe(400);
  expect(over.body.error.message).toContain("10 MB");
});
