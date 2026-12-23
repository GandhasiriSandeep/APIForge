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

test("the tree shows collections with their folders and requests", async () => {
  const mine = (await asha.call("post", "/collections", { name: "Drafts", teamId: null })).body.id;
  const folder = await addFolder("Admin");
  const inner = await addFolder("Refunds", folder);
  const saved = await addRequest({ folderId: inner });
  expect(await asha.tree()).toEqual([
    { id: mine, name: "Drafts", teamId: null, teamName: null, ownerName: null, access: "admin", canEdit: true, forkedFromId: null, canLeave: false, folders: [], requests: [] },
    {
      id: shared, name: "Orders", teamId, teamName: "Payments", ownerName: null, access: "admin", canEdit: true, forkedFromId: null, canLeave: false,
      folders: [{ id: folder, parentId: null, name: "Admin" }, { id: inner, parentId: folder, name: "Refunds" }],
      requests: [{ id: saved, folderId: inner, name: "Create order", method: "POST", version: 1 }],
    },
  ]);
});

test("a saved request comes back exactly as it was, switched-off rows included", async () => {
  const id = await addRequest();
  const { body } = await viewer.call("get", `/requests/${id}`);
  expect(body).toEqual({
    id, collectionId: shared, name: "Create order", canEdit: false, content,
    version: { number: 1, comment: "First version", isBreakingChange: false, createdBy: "asha", createdAt: expect.stringMatching(/^\d{4}-.*Z$/) },
  });
  for (const body of [{ type: "none" }, { type: "json", content: '{"a": 1.10}' }, { type: "raw", content: "" }]) {
    const other = await addRequest({ content: { ...content, auth: { type: "none" }, body } });
    expect((await asha.call("get", `/requests/${other}`)).body.content.body).toEqual(body);
  }
});

test("every save adds a version and keeps the earlier ones", async () => {
  const id = await addRequest();
  const save = (over: object) => asha.call("post", `/requests/${id}/versions`, { content, comment: "x", isBreakingChange: false, ...over });
  const second = await save({ content: { ...content, method: "PUT" }, comment: "Use PUT", isBreakingChange: true });
  expect(second.status).toBe(201);
  expect(second.body).toMatchObject({ content: { method: "PUT" }, version: { number: 2, comment: "Use PUT", isBreakingChange: true } });
  expect((await asha.tree())[0].requests[0]).toMatchObject({ method: "PUT", version: 2 });

  const more = await Promise.all([save({}), save({}), save({})]);
  expect(more.map((r) => r.body.version.number).sort()).toEqual([3, 4, 5]);
  const [rows] = await pool.query<RowDataPacket[]>("SELECT method FROM api_versions WHERE api_definition_id = ? ORDER BY version_number", [id]);
  expect(rows.map((r) => r.method)).toEqual(["POST", "PUT", "POST", "POST", "POST"]);
});

test("a save needs a comment", async () => {
  expect((await asha.call("post", `/collections/${shared}/requests`, newRequest({ comment: "  " }))).status).toBe(400);
  const id = await addRequest();
  expect((await asha.call("post", `/requests/${id}/versions`, { content, comment: "", isBreakingChange: false })).status).toBe(400);
});

test("viewers read a team's collection but change nothing", async () => {
  const id = await addRequest();
  const folder = await addFolder("F");
  expect((await viewer.tree())[0]).toMatchObject({ id: shared, canEdit: false });
  const attempts = [
    viewer.call("post", "/collections", { name: "N", teamId }),
    viewer.call("patch", `/collections/${shared}`, { name: "N" }),
    viewer.call("delete", `/collections/${shared}`),
    viewer.call("post", `/collections/${shared}/folders`, { name: "N", parentId: null }),
    viewer.call("patch", `/folders/${folder}`, { name: "N" }),
    viewer.call("delete", `/folders/${folder}`),
    viewer.call("post", `/collections/${shared}/requests`, newRequest()),
    viewer.call("post", `/requests/${id}/versions`, { content, comment: "x", isBreakingChange: false }),
    viewer.call("patch", `/requests/${id}`, { name: "N" }),
    viewer.call("delete", `/requests/${id}`),
  ];
  for (const attempt of attempts) expect((await attempt).status).toBe(403);
});

test("people outside the team see none of it", async () => {
  const id = await addRequest();
  const folder = await addFolder("F");
  expect(await outsider.tree()).toEqual([]);
  const attempts = [
    outsider.call("post", "/collections", { name: "N", teamId }),
    outsider.call("patch", `/collections/${shared}`, { name: "N" }),
    outsider.call("delete", `/collections/${shared}`),
    outsider.call("delete", `/folders/${folder}`),
    outsider.call("get", `/requests/${id}`),
    outsider.call("post", `/requests/${id}/versions`, { content, comment: "x", isBreakingChange: false }),
    outsider.call("delete", `/requests/${id}`),
  ];
  for (const attempt of attempts) expect((await attempt).status).toBe(404);
});

test("renames and deletes", async () => {
  const folder = await addFolder("F");
  const id = await addRequest({ folderId: folder });
  await asha.call("patch", `/collections/${shared}`, { name: "Orders 2" });
  await asha.call("patch", `/folders/${folder}`, { name: "F2" });
  await asha.call("patch", `/requests/${id}`, { name: "R2" });
  expect((await asha.tree())[0]).toMatchObject({ name: "Orders 2", folders: [{ name: "F2" }], requests: [{ name: "R2" }] });
  expect((await asha.call("delete", `/folders/${folder}`)).status).toBe(204);
  expect((await asha.tree())[0]).toMatchObject({ folders: [], requests: [] });
  expect((await asha.call("get", `/requests/${id}`)).status).toBe(404);
  expect((await asha.call("delete", `/collections/${shared}`)).status).toBe(204);
  expect(await asha.tree()).toEqual([]);
});

test("requests and folders move within their collection, with everything in them", async () => {
  const [a, b] = [await addFolder("A"), await addFolder("B")];
  const inner = await addFolder("Inner", a);
  const id = await addRequest({ folderId: inner });
  const place = async () => {
    const [{ folders, requests }] = await asha.tree();
    return [folders.find((f: any) => f.id === inner).parentId, requests[0].folderId, requests[0].version];
  };
  expect((await asha.call("patch", `/folders/${inner}`, { parentId: b })).status).toBe(204);
  expect(await place()).toEqual([b, inner, 1]);
  expect((await asha.call("patch", `/requests/${id}`, { folderId: a })).status).toBe(204);
  await asha.call("patch", `/folders/${inner}`, { parentId: null });
  expect(await place()).toEqual([null, a, 1]);
  await asha.call("patch", `/requests/${id}`, { folderId: null });
  expect(await place()).toEqual([null, null, 1]);
  expect((await asha.call("patch", `/requests/${id}`, {})).status).toBe(400);

  const mine = (await asha.call("post", "/collections", { name: "Mine", teamId: null })).body.id;
  const elsewhere = (await asha.call("post", `/collections/${mine}/folders`, { name: "F", parentId: null })).body.id;
  expect((await asha.call("patch", `/requests/${id}`, { folderId: elsewhere })).status).toBe(404);
  expect((await asha.call("patch", `/folders/${a}`, { parentId: elsewhere })).status).toBe(404);
  for (const [person, status] of [[viewer, 403], [outsider, 404]] as const) {
    expect((await person.call("patch", `/requests/${id}`, { folderId: a })).status).toBe(status);
    expect((await person.call("patch", `/folders/${a}`, { parentId: b })).status).toBe(status);
  }
});

test("a folder cannot end up inside itself, also when two people move at once", async () => {
  const [a, b] = [await addFolder("A"), await addFolder("B")];
  const inner = await addFolder("Inner", a);
  for (const parentId of [a, inner]) expect((await asha.call("patch", `/folders/${a}`, { parentId })).status).toBe(400);
  const both = await Promise.all([asha.call("patch", `/folders/${a}`, { parentId: b }), asha.call("patch", `/folders/${b}`, { parentId: a })]);
  expect(both.map((r) => r.status).sort()).toEqual([204, 400]);
});

test("a move cannot nest folders too deep", async () => {
  let deepest: number | null = null;
  for (let level = 1; level <= 9; level++) deepest = await addFolder(`L${level}`, deepest);
  const top = await addFolder("Top");
  await addFolder("Below", top);
  expect((await asha.call("patch", `/folders/${top}`, { parentId: deepest })).status).toBe(400);
  expect((await asha.call("patch", `/folders/${await addFolder("Single")}`, { parentId: deepest })).status).toBe(204);
});

test("a folder from another collection is refused", async () => {
  const mine = (await asha.call("post", "/collections", { name: "Mine", teamId: null })).body.id;
  const elsewhere = await addFolder("F");
  expect((await asha.call("post", `/collections/${mine}/folders`, { name: "N", parentId: elsewhere })).status).toBe(404);
  expect((await asha.call("post", `/collections/${mine}/requests`, newRequest({ folderId: elsewhere }))).status).toBe(404);
});

test("folders nest ten deep, and the whole stack can still be deleted", async () => {
  let parent: number | null = null;
  let top = 0;
  for (let level = 1; level <= 10; level++) {
    parent = await addFolder(`L${level}`, parent);
    if (level === 1) top = parent;
  }
  expect((await asha.call("post", `/collections/${shared}/folders`, { name: "L11", parentId: parent })).status).toBe(400);
  const id = await addRequest({ folderId: parent });
  const [versions] = await pool.query<RowDataPacket[]>("SELECT id, created_by FROM api_versions WHERE api_definition_id = ?", [id]);
  await pool.query("INSERT INTO version_comments (api_version_id, user_id, body) VALUES (?, ?, 'hi')", [versions[0]!.id, versions[0]!.created_by]);
  expect(top).toBeGreaterThan(0);
  expect((await asha.call("delete", `/collections/${shared}`)).status).toBe(204);
});

test("a team with collections cannot be deleted", async () => {
  expect((await asha.call("delete", `/teams/${teamId}`)).status).toBe(409);
});

const saveVersion = (id: number, over: object = {}) =>
  asha.call("post", `/requests/${id}/versions`, { content: { ...content, method: "PUT" }, comment: "Use PUT", isBreakingChange: true, ...over });

test("lists versions newest first, and reads any of them", async () => {
  const id = await addRequest();
  await saveVersion(id);
  await viewer.call("post", `/requests/${id}/versions/1/comments`, { body: "Why POST?" });
  const list = await viewer.call("get", `/requests/${id}/versions`);
  const at = expect.stringMatching(/Z$/);
  expect(list.body).toEqual([
    { number: 2, comment: "Use PUT", isBreakingChange: true, createdBy: "asha", createdAt: at, commentCount: 0 },
    { number: 1, comment: "First version", isBreakingChange: false, createdBy: "asha", createdAt: at, commentCount: 1 },
  ]);
  const first = await viewer.call("get", `/requests/${id}/versions/1`);
  expect(first.body).toEqual({
    number: 1,
    content,
    comments: [{ id: expect.any(Number), body: "Why POST?", author: "viewer", isMine: true, createdAt: at }],
  });
  expect((await asha.call("get", `/requests/${id}/versions/1`)).body.comments[0].isMine).toBe(false);
  expect((await asha.call("get", `/requests/${id}/versions/3`)).status).toBe(404);
});

test("people delete only their own comments", async () => {
  const id = await addRequest();
  const path = `/requests/${id}/versions/1/comments`;
  const comment = (await viewer.call("post", path, { body: "Hi" })).body.id;
  expect((await asha.call("delete", `${path}/${comment}`)).status).toBe(404);
  expect((await viewer.call("delete", `${path}/${comment}`)).status).toBe(204);
  expect((await viewer.call("get", `/requests/${id}/versions/1`)).body.comments).toEqual([]);
  expect((await viewer.call("post", path, { body: "  " })).status).toBe(400);
  expect((await viewer.call("post", `/requests/${id}/versions/9/comments`, { body: "Hi" })).status).toBe(404);
});

test("versions and comments are hidden from people outside the team", async () => {
  const id = await addRequest();
  const comment = (await viewer.call("post", `/requests/${id}/versions/1/comments`, { body: "Hi" })).body.id;
  const attempts = [
    outsider.call("get", `/requests/${id}/versions`),
    outsider.call("get", `/requests/${id}/versions/1`),
    outsider.call("post", `/requests/${id}/versions/1/comments`, { body: "Hi" }),
    outsider.call("delete", `/requests/${id}/versions/1/comments/${comment}`),
  ];
  for (const attempt of attempts) expect((await attempt).status).toBe(404);
});

const postman = {
  info: { name: "Shop", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
  item: [
    { name: "Admin", item: [{ name: "Refund", request: { method: "POST", url: "{{base}}/refunds" } }] },
    { name: "Ping", request: { url: "{{base}}/ping", auth: { type: "oauth2" } } },
  ],
  variable: [{ key: "base", value: "https://x.test" }, { key: "token", value: "hunter2", type: "secret" }],
};

test("imports a Postman collection into a team, with an environment for its variables", async () => {
  await pool.query("DELETE FROM environments");
  const res = await asha.call("post", "/collections/import", { teamId, file: JSON.stringify(postman) });
  expect(res.status).toBe(201);
  expect(res.body).toEqual({
    id: expect.any(Number), name: "Shop", folderCount: 1, requestCount: 2, environmentName: "Shop",
    warnings: [{ message: expect.stringContaining("oauth2"), requests: ["Ping"] }],
  });
  const tree = (await viewer.tree()).find((c) => c.id === res.body.id);
  expect(tree).toMatchObject({ teamId, folders: [{ name: "Admin" }], requests: [{ name: "Ping", version: 1 }, { name: "Refund", folderId: tree.folders[0].id }] });
  const refund = await asha.call("get", `/requests/${tree.requests[1].id}`);
  expect(refund.body).toMatchObject({ content: { method: "POST", url: "{{base}}/refunds" }, version: { comment: "Imported from Postman" } });
  const environments = (await viewer.call("get", "/environments")).body;
  expect(environments).toMatchObject([{ name: "Shop", scope: "team", teamId, variables: [{ key: "base", value: "https://x.test" }, { key: "token", value: null }] }]);
});

test("an import follows the same rules as creating a collection, and leaves nothing behind when refused", async () => {
  expect((await viewer.call("post", "/collections/import", { teamId, file: JSON.stringify(postman) })).status).toBe(403);
  expect((await outsider.call("post", "/collections/import", { teamId, file: JSON.stringify(postman) })).status).toBe(404);
  const wrong = await asha.call("post", "/collections/import", { teamId: null, file: JSON.stringify({ hello: 1 }) });
  expect(wrong.status).toBe(400);
  expect(wrong.body.error.message).toContain("Postman collection");
  expect((await asha.tree()).map((c) => c.id)).toEqual([shared]);
  const mine = await outsider.call("post", "/collections/import", { teamId: null, file: JSON.stringify({ ...postman, variable: [] }) });
  expect(mine.body).toMatchObject({ environmentName: null });
});

test("imports an OpenAPI file, up to 10 MB", async () => {
  await pool.query("DELETE FROM environments");
  const openapi = { openapi: "3.0.0", info: { title: "Pets" }, servers: [{ url: "https://x.test" }], paths: { "/pets": { get: { tags: ["Pets"] } } } };
  // Quotes double in size on their way here, which must not count against the limit.
  const file = JSON.stringify({ ...openapi, "x-notes": '"'.repeat(4_900_000) });
  const res = await asha.call("post", "/collections/import", { teamId: null, file });
  expect(res.body).toMatchObject({ name: "Pets", folderCount: 1, requestCount: 1, environmentName: "Pets" });
  const tree = (await asha.tree()).find((c) => c.id === res.body.id);
  expect((await asha.call("get", `/requests/${tree.requests[0].id}`)).body.version.comment).toBe("Imported from OpenAPI");
  expect((await asha.call("post", "/collections/import", { teamId: null, file: " ".repeat(10_000_001) })).status).toBe(400);
});

test("form-data and file bodies are saved with the names of their files", async () => {
  const bodies = [
    { type: "form-data", fields: [{ key: "a", value: "1", enabled: true, isFile: false }, { key: "f", value: "a.png", enabled: false, isFile: true }] },
    { type: "binary", fileName: "a.png" },
  ];
  for (const body of bodies) {
    const content = { method: "POST", url: "x", params: [], headers: [], auth: { type: "none" }, body };
    const res = await asha.call("post", `/collections/${shared}/requests`, { name: "Upload", folderId: null, content, comment: "c" });
    expect(res.status).toBe(201);
    expect((await asha.call("get", `/requests/${res.body.id}`)).body.content.body).toEqual(body);
  }
});

test("everyone who can open a collection can export it, with the newest versions", async () => {
  const folder = await addFolder("Admin");
  const id = await addRequest({ folderId: folder });
  await asha.call("post", `/requests/${id}/versions`, { content: { ...content, method: "PUT" }, comment: "Use PUT", isBreakingChange: false });
  const { status, body } = await viewer.call("get", `/collections/${shared}/export`);
  expect(status).toBe(200);
  expect(body).toMatchObject({ info: { name: "Orders" }, item: [{ name: "Admin", item: [{ name: "Create order", request: { method: "PUT" } }] }] });

  const copy = await outsider.call("post", "/collections/import", { teamId: null, file: JSON.stringify(body) });
  expect(copy.body).toMatchObject({ folderCount: 1, requestCount: 1, warnings: [] });
  const request = (await outsider.tree())[0].requests[0];
  expect((await outsider.call("get", `/requests/${request.id}`)).body.content).toEqual({ ...content, method: "PUT" });
  expect((await outsider.call("get", `/collections/${shared}/export`)).status).toBe(404);
  const openApi = await viewer.call("get", `/collections/${shared}/export/openapi`);
  expect(openApi.body).toMatchObject({ file: { openapi: "3.0.3", info: { title: expect.any(String) } }, warnings: expect.any(Array) });
  expect((await outsider.call("get", `/collections/${shared}/export/openapi`)).status).toBe(404);
});
