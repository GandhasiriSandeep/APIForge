import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import mysql, { type Pool } from "mysql2/promise";
import { pino } from "pino";
import request from "supertest";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/app.js";
import { createDevAuth } from "../src/auth/dev.js";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.js";
import { createSecretBox } from "../src/environments/secret-box.js";
import { createTestDatabase } from "./db.js";

const dev = createDevAuth();
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
let server: Server;
let isExpired = false;
type Client = Awaited<ReturnType<typeof signIn>>;
let asha: Client, ben: Client, viewer: Client, outsider: Client;
let teamId: number, collectionId: number, requestId: number;
let sockets: WebSocket[] = [];

const content = { method: "GET", url: "/a", params: [], headers: [], auth: { type: "none" }, body: { type: "none" } };
const url = (path: string, params: object[] = []) => ({ url: path, params });

async function signIn(name: string) {
  const token = await dev.issue({ ssoId: name, email: `${name}@example.com`, displayName: name });
  const call = (method: "get" | "post" | "patch" | "delete", path: string, body?: object) =>
    request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`).send(body);
  const { id } = (await call("get", "/me")).body;
  return { id: id as number, token, name, call };
}

function connect() {
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/live`);
  sockets.push(ws);
  const messages: any[] = [];
  const closed = new Promise<number>((resolve) => ws.on("close", resolve));
  ws.on("message", (data) => messages.push(JSON.parse(data.toString())));
  return {
    ws, messages, closed,
    send: (message: object) => ws.send(JSON.stringify(message)),
    /** Takes the next message of a type, waiting for it if needed. */
    async next(type: string) {
      await expect.poll(() => messages.some((m) => m.type === type)).toBe(true);
      return messages.splice(messages.findIndex((m) => m.type === type), 1)[0];
    },
    count: (type: string) => messages.filter((m) => m.type === type).length,
  };
}

async function join(who: Client, id = requestId) {
  const socket = connect();
  await new Promise((r) => socket.ws.on("open", r));
  socket.send({ type: "hello", token: who.token });
  await socket.next("ready");
  socket.send({ type: "open", requestId: id });
  return { ...socket, opened: await socket.next("opened") };
}

beforeAll(async () => {
  db = await createTestDatabase();
  await migrate(db.url, MIGRATIONS_DIR);
  pool = mysql.createPool(db.url);
  app = createApp({
    pool,
    logger: pino({ level: "silent" }),
    verify: async (token) => {
      if (isExpired) throw new Error("expired");
      return dev.verify(token);
    },
    publicConfig: { authMode: "dev" },
    runnerUrl: "http://127.0.0.1:1", grpcRunnerUrl: "http://127.0.0.1:1",
    secrets: createSecretBox(Buffer.alloc(32).toString("base64")),
    liveHeartbeatMs: 100,
  });
  server = createServer(app);
  server.on("upgrade", app.handleUpgrade);
  server.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  [asha, ben, viewer, outsider] = [await signIn("asha"), await signIn("ben"), await signIn("viewer"), await signIn("outsider")];
  teamId = (await asha.call("post", "/teams", { name: "Payments" })).body.id;
  await asha.call("post", `/teams/${teamId}/members`, { email: "ben@example.com", role: "member" });
  await asha.call("post", `/teams/${teamId}/members`, { email: "viewer@example.com", role: "viewer" });
});
beforeEach(async () => {
  collectionId = (await asha.call("post", "/collections", { name: "Orders", teamId })).body.id;
  requestId = (await asha.call("post", `/collections/${collectionId}/requests`, { name: "Get", folderId: null, content, comment: "x" })).body.id;
});
afterEach(async () => {
  isExpired = false;
  sockets.forEach((s) => s.terminate());
  sockets = [];
  await new Promise((r) => setTimeout(r, 20));
});
afterAll(async () => {
  app.closeLive();
  server.close();
  await pool.end();
  await db.drop();
});

test("people see each other and each other's edits, and the sender gets its own back", async () => {
  const a = await join(asha);
  expect(a.opened).toEqual({ type: "opened", requestId, version: 1, fields: {}, people: [{ userId: asha.id, name: "asha" }] });
  const b = await join(ben);
  expect(b.opened.people).toHaveLength(2);
  await expect.poll(() => a.messages.filter((m) => m.type === "people").at(-1)?.people.length).toBe(2);

  a.send({ type: "edit", requestId, fields: { url: url("/b?x=1", [{ key: "x", value: "1", enabled: true }]), method: "PUT" } });
  const edit = { type: "edit", requestId, fields: { method: "PUT", url: url("/b?x=1", [{ key: "x", value: "1", enabled: true }]) }, by: { userId: asha.id, name: "asha" } };
  expect(await b.next("edit")).toEqual({ ...edit, mine: false });
  expect(await a.next("edit")).toEqual({ ...edit, mine: true });

  // Someone who comes later gets the unsaved state.
  expect((await join(viewer)).opened.fields).toEqual(edit.fields);
  b.send({ type: "close", requestId });
  await expect.poll(() => a.messages.filter((m) => m.type === "people").at(-1)?.people.map((p: any) => p.name).sort()).toEqual(["asha", "viewer"]);
});

test("viewers watch but cannot change anything, others get nothing", async () => {
  const a = await join(asha);
  const v = await join(viewer);
  v.send({ type: "edit", requestId, fields: { method: "DELETE" } });
  await v.next("denied");
  a.send({ type: "edit", requestId, fields: { method: "PUT" } });
  await a.next("edit");
  expect(a.count("edit")).toBe(0);

  const o = connect();
  await new Promise((r) => o.ws.on("open", r));
  o.send({ type: "hello", token: outsider.token });
  o.send({ type: "open", requestId });
  expect(await o.next("denied")).toEqual({ type: "denied", requestId });
  o.send({ type: "edit", requestId, fields: { method: "DELETE" } });
  a.send({ type: "edit", requestId, fields: { method: "PATCH" } });
  expect((await a.next("edit")).fields).toEqual({ method: "PATCH" });
  expect(o.count("edit")).toBe(0);
});

test("a connection needs a valid token, also after a while", async () => {
  for (const first of [{ type: "hello", token: "wrong" }, { type: "open", requestId }]) {
    const c = connect();
    await new Promise((r) => c.ws.on("open", r));
    c.send(first);
    expect(await c.closed).toBe(4401);
  }
  const a = await join(asha);
  isExpired = true;
  expect(await a.closed).toBe(4401);
});

test("someone who loses access stops receiving", async () => {
  const a = await join(asha);
  const b = await join(ben);
  await asha.call("delete", `/teams/${teamId}/members/${ben.id}`).expect(204);
  await b.next("denied");
  a.send({ type: "edit", requestId, fields: { method: "PUT" } });
  await a.next("edit");
  expect(b.count("edit")).toBe(0);
  await asha.call("post", `/teams/${teamId}/members`, { email: "ben@example.com", role: "member" });
});

test("typed credentials are not passed on, variables are", async () => {
  const a = await join(asha);
  const headers = (value: string) => [{ key: "X-Api-Key", value, enabled: true }];
  a.send({ type: "edit", requestId, fields: { method: "PUT", auth: { type: "bearer", token: "s3cret" }, headers: headers("s3cret") } });
  expect((await a.next("edit")).fields).toEqual({ method: "PUT" });
  a.send({ type: "edit", requestId, fields: { auth: { type: "bearer", token: "{{token}}" }, headers: headers("{{key}}") } });
  expect((await a.next("edit")).fields).toEqual({ auth: { type: "bearer", token: "{{token}}" }, headers: headers("{{key}}") });
});

test("a save tells everyone, and only what is still unsaved stays in the draft", async () => {
  const a = await join(asha);
  const b = await join(ben);
  a.send({ type: "edit", requestId, fields: { method: "PUT", url: url("/new") } });
  await b.next("edit");
  await ben.call("post", `/requests/${requestId}/versions`, { content: { ...content, method: "PUT" }, comment: "x", isBreakingChange: false }).expect(201);
  expect(await a.next("saved")).toEqual({ type: "saved", requestId, version: 2, by: { userId: ben.id, name: "ben" } });
  expect(await a.next("changed")).toEqual({ type: "changed", collectionId });
  await expect.poll(async () => (await join(viewer)).opened).toMatchObject({ version: 2, fields: { url: url("/new") } });
  expect((await join(viewer)).opened.fields).not.toHaveProperty("method");
});

test("changes to folders, names and requests are announced", async () => {
  const a = await join(asha);
  const attempts: [Parameters<Client["call"]>[0], string, object?][] = [
    ["patch", `/collections/${collectionId}`, { name: "N" }],
    ["post", `/collections/${collectionId}/folders`, { name: "F", parentId: null }],
    ["patch", `/requests/${requestId}`, { name: "N" }],
    ["delete", `/requests/${requestId}`],
  ];
  for (const [method, path, body] of attempts) {
    expect((await ben.call(method, path, body)).status).toBeLessThan(300);
    expect(await a.next("changed")).toEqual({ type: "changed", collectionId });
  }
});

test("a message that makes no sense ends the connection, not the server", async () => {
  for (const text of ["{", '{"type":"nope"}', '{"type":"edit","requestId":1,"fields":{"method":"MAGIC"}}']) {
    const a = await join(asha);
    a.ws.send(text);
    expect(await a.closed).toBe(1008);
  }
  expect((await asha.call("get", "/me")).status).toBe(200);
});

test("other addresses do not accept a WebSocket", async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/other`);
  await expect(new Promise((_, reject) => ws.on("error", reject))).rejects.toThrow();
});
