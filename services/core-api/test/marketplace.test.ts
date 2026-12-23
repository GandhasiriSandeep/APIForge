import mysql, { type Pool, type RowDataPacket } from "mysql2/promise";
import { pino } from "pino";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { createDevAuth } from "../src/auth/dev.js";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.js";
import { createSecretBox } from "../src/environments/secret-box.js";
import { createTestDatabase } from "./db.js";

const dev = createDevAuth();
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
type Client = Awaited<ReturnType<typeof signIn>>;
let asha: Client, viewer: Client, outsider: Client;
let teamId: number;
let shared: number;

async function signIn(name: string) {
  const token = await dev.issue({ ssoId: name, email: `${name}@example.com`, displayName: name });
  const call = (method: "get" | "post" | "put" | "patch" | "delete", path: string, body?: object) =>
    request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`).send(body);
  await call("get", "/me");
  return { call, tree: async () => (await call("get", "/collections")).body as any[] };
}

const row = (key: string, value: string, enabled = true) => ({ key, value, enabled });
const content = {
  method: "POST",
  url: "{{base}}/orders?page=1",
  params: [row("page", "1"), row("debug", "1", false)],
  headers: [row("X-A", "1"), row("X-B", "2", false)],
  auth: { type: "bearer", token: "{{token}}" },
  body: { type: "urlencoded", fields: [row("a", "1"), row("b", "é", false)] },
};
const newRequest = (over: object = {}) => ({ name: "Create order", folderId: null, content, comment: "First version", ...over });
const addRequest = async (over: object = {}) => (await asha.call("post", `/collections/${shared}/requests`, newRequest(over))).body.id as number;
const addFolder = async (name: string, parentId: number | null = null) =>
  (await asha.call("post", `/collections/${shared}/folders`, { name, parentId })).body.id as number;

beforeAll(async () => {
  db = await createTestDatabase();
  await migrate(db.url, MIGRATIONS_DIR);
  pool = mysql.createPool(db.url);
  app = createApp({
    pool,
    logger: pino({ level: "silent" }),
    verify: dev.verify,
    publicConfig: { authMode: "dev" },
    runnerUrl: "http://127.0.0.1:1", grpcRunnerUrl: "http://127.0.0.1:1",
    secrets: createSecretBox(Buffer.alloc(32).toString("base64")),
  });
  [asha, viewer, outsider] = [await signIn("asha"), await signIn("viewer"), await signIn("outsider")];
  teamId = (await asha.call("post", "/teams", { name: "Payments" })).body.id;
  await asha.call("post", `/teams/${teamId}/members`, { email: "viewer@example.com", role: "viewer" });
});
beforeEach(async () => {
  await pool.query("DELETE FROM collections");
  shared = (await asha.call("post", "/collections", { name: "Orders", teamId })).body.id;
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

const publish = (description: string | null = "Everything about orders", by = asha, id = shared) => by.call("put", `/collections/${id}/publication`, { description });
const market = async (q = "") => (await outsider.call("get", `/marketplace?q=${encodeURIComponent(q)}`)).body;

test("nothing is in the marketplace until an admin publishes it", async () => {
  const folder = await addFolder("Admin");
  const id = await addRequest({ folderId: folder });
  expect(await market()).toEqual({ collections: [], hasMore: false });
  expect((await outsider.call("get", `/marketplace/${shared}`)).status).toBe(404);
  expect((await outsider.call("get", `/marketplace/requests/${id}`)).status).toBe(404);
  expect((await publish("x", outsider)).status).toBe(404);
  expect((await publish("x", viewer)).status).toBe(403);
  expect((await asha.call("get", `/collections/${shared}/publication`)).body).toEqual({ isPublic: false, description: null });

  expect((await publish()).status).toBe(204);
  expect((await asha.call("get", `/collections/${shared}/publication`)).body).toEqual({ isPublic: true, description: "Everything about orders" });
  expect(await market()).toEqual({
    collections: [{ id: shared, name: "Orders", description: "Everything about orders", owner: "Payments", requestCount: 1 }],
    hasMore: false,
  });
  expect((await outsider.call("get", `/marketplace/${shared}`)).body).toEqual({
    id: shared, name: "Orders", description: "Everything about orders", owner: "Payments",
    folders: [{ id: folder, parentId: null, name: "Admin" }],
    requests: [{ id, folderId: folder, name: "Create order", method: "POST", version: 1 }],
  });
  expect((await outsider.call("get", `/marketplace/requests/${id}`)).body).toEqual({ name: "Create order", content });

  expect((await asha.call("delete", `/collections/${shared}/publication`)).status).toBe(204);
  expect(await market()).toEqual({ collections: [], hasMore: false });
  expect((await outsider.call("get", `/marketplace/requests/${id}`)).status).toBe(404);
  const [log] = await pool.query<RowDataPacket[]>("SELECT action FROM audit_log WHERE entity_id = ? AND action LIKE 'collection.%published' ORDER BY id", [shared]);
  expect(log.map((l) => l.action)).toEqual(["collection.published", "collection.unpublished"]);
});

test("the marketplace is read-only and does not show earlier versions or comments", async () => {
  const id = await addRequest();
  await asha.call("post", `/requests/${id}/versions`, { content: { ...content, method: "PUT" }, comment: "Use PUT", isBreakingChange: false });
  await publish();
  expect((await outsider.call("get", `/marketplace/requests/${id}`)).body.content.method).toBe("PUT");
  expect(await outsider.tree()).toEqual([]);
  for (const [method, path, body] of [
    ["get", `/requests/${id}`], ["get", `/requests/${id}/versions`], ["get", `/requests/${id}/versions/1`],
    ["post", `/requests/${id}/versions/2/comments`, { body: "x" }],
    ["post", `/requests/${id}/versions`, { content, comment: "x", isBreakingChange: false }],
    ["patch", `/collections/${shared}`, { name: "x" }], ["delete", `/collections/${shared}`],
    ["get", `/collections/${shared}/permissions`], ["get", `/collections/${shared}/publication`],
  ] as const) {
    expect((await outsider.call(method, path, body)).status, `${method} ${path}`).toBe(404);
  }
});

test("typed credentials do not leave with a published collection", async () => {
  const typed = { ...content, auth: { type: "bearer", token: "s3cret-token" }, headers: [row("X-Api-Key", "s3cret-key"), row("X-A", "1")] };
  const id = await addRequest({ content: typed });
  await publish();
  const seen = await outsider.call("get", `/marketplace/requests/${id}`);
  expect(seen.body.content).toMatchObject({ auth: { type: "bearer", token: "" }, headers: [row("X-Api-Key", ""), row("X-A", "1")] });

  const openApi = await outsider.call("get", `/collections/${shared}/export/openapi`);
  expect(openApi.body.file.openapi).toBe("3.0.3");
  expect(openApi.text).not.toContain("s3cret-token");
  const file = await outsider.call("get", `/collections/${shared}/export`);
  expect(file.status).toBe(200);
  expect(file.text).not.toContain("s3cret");
  const fork = await outsider.call("post", `/collections/${shared}/fork`, { name: "Mine", teamId: null });
  expect(fork.status).toBe(201);
  const copy = (await outsider.tree())[0];
  expect(copy).toMatchObject({ id: fork.body.id, forkedFromId: shared });
  expect((await outsider.call("get", `/requests/${copy.requests[0].id}`)).body.content.auth).toEqual({ type: "bearer", token: "" });
  // A copy is not published just because the original is.
  expect((await market()).collections).toHaveLength(1);

  // People with access of their own get everything, as before.
  expect((await viewer.call("get", `/collections/${shared}/export`)).text).toContain("s3cret-token");
});

test("search looks at names, descriptions and owners", async () => {
  const mine = (await asha.call("post", "/collections", { name: "100% drafts", teamId: null })).body.id;
  await publish();
  await publish(null, asha, mine);
  const names = async (q: string) => (await market(q)).collections.map((c: any) => c.name);
  expect(await names("")).toEqual(["100% drafts", "Orders"]);
  expect(await names("ORD")).toEqual(["Orders"]);
  expect(await names("everything")).toEqual(["Orders"]);
  expect(await names("payments")).toEqual(["Orders"]);
  expect(await names("asha")).toEqual(["100% drafts"]);
  expect(await names("100%")).toEqual(["100% drafts"]);
  expect(await names("_")).toEqual([]);
});

test("a long list says that there is more", async () => {
  await pool.query("INSERT INTO collections (owner_user_id, name, is_public, created_by) SELECT u.id, CONCAT('C', n.i), TRUE, u.id FROM users u JOIN (WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 101) SELECT i FROM s) n WHERE u.display_name = 'asha'");
  const all = await market();
  expect(all.collections).toHaveLength(100);
  expect(all.hasMore).toBe(true);
});
