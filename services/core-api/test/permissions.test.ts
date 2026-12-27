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
let asha: Client, viewer: Client, outsider: Client, member: Client, guest: Client;
let teamId: number;
let otherTeam: number;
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
  [asha, viewer, outsider, member, guest] = [await signIn("asha"), await signIn("viewer"), await signIn("outsider"), await signIn("member"), await signIn("guest")];
  teamId = (await asha.call("post", "/teams", { name: "Payments" })).body.id;
  await asha.call("post", `/teams/${teamId}/members`, { email: "viewer@example.com", role: "viewer" });
  await asha.call("post", `/teams/${teamId}/members`, { email: "member@example.com", role: "member" });
  // Asha is in both teams. Outsider and guest are only in this one.
  otherTeam = (await asha.call("post", "/teams", { name: "Support" })).body.id;
  await asha.call("post", `/teams/${otherTeam}/members`, { email: "outsider@example.com", role: "member" });
  await asha.call("post", `/teams/${otherTeam}/members`, { email: "guest@example.com", role: "viewer" });
});
const grant = (client: Client, body: object, id = shared) => client.call("post", `/collections/${id}/permissions`, body);
const accessOf = async (client: Client) => (await client.tree()).find((c) => c.id === shared)?.access;

beforeEach(async () => {
  await pool.query("DELETE FROM collections");
  shared = (await asha.call("post", "/collections", { name: "Orders", teamId })).body.id;
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

test("the team role decides, until someone is given more", async () => {
  expect(await Promise.all([asha, member, viewer, outsider].map(accessOf))).toEqual(["admin", "editor", "viewer", undefined]);

  await grant(asha, { email: "viewer@example.com", permission: "editor" });
  await grant(asha, { email: "member@example.com", permission: "viewer" });
  // A lower permission does not take away what the team gives.
  expect(await Promise.all([viewer, member].map(accessOf))).toEqual(["editor", "editor"]);
  const id = await addRequest();
  expect((await viewer.call("patch", `/requests/${id}`, { name: "Renamed" })).status).toBe(204);
});

test("a person outside the team gets just the one collection", async () => {
  const other = (await asha.call("post", "/collections", { name: "Other", teamId })).body.id;
  const id = await addRequest();
  const given = await grant(asha, { email: "outsider@example.com", permission: "viewer" });
  expect(given.status).toBe(200);
  expect(given.body).toEqual([{ id: expect.any(Number), kind: "user", name: "outsider", email: "outsider@example.com", teamId: null, permission: "viewer" }]);

  expect(await outsider.tree()).toMatchObject([{ id: shared, access: "viewer", canEdit: false, canLeave: true, teamName: "Payments" }]);
  expect((await outsider.call("get", `/requests/${id}`)).status).toBe(200);
  expect((await outsider.call("get", `/requests/${id}/versions`)).status).toBe(200);
  expect((await outsider.call("patch", `/requests/${id}`, { name: "x" })).status).toBe(403);
  expect((await outsider.call("patch", `/collections/${other}`, { name: "x" })).status).toBe(404);

  // Giving again changes the permission.
  const changed = await grant(asha, { email: "Outsider@example.com", permission: "editor" });
  expect(changed.body).toMatchObject([{ id: given.body[0].id, permission: "editor" }]);
  expect((await outsider.call("patch", `/requests/${id}`, { name: "x" })).status).toBe(204);

  expect((await asha.call("delete", `/collections/${shared}/permissions/${given.body[0].id}`)).status).toBe(204);
  expect(await outsider.tree()).toEqual([]);
});

test("a personal collection can be shared, and shows whose it is", async () => {
  const mine = (await asha.call("post", "/collections", { name: "Drafts", teamId: null })).body.id;
  await grant(asha, { email: "outsider@example.com", permission: "viewer" }, mine);
  expect(await outsider.tree()).toMatchObject([{ id: mine, teamName: null, ownerName: "asha" }]);
  expect((await grant(asha, { email: "asha@example.com", permission: "viewer" }, mine)).status).toBe(409);
});

test("a team can be given access, and its viewers still only read", async () => {
  const given = await grant(asha, { teamId: otherTeam, permission: "editor" });
  expect(given.body).toEqual([{ id: expect.any(Number), kind: "team", name: "Support", email: null, teamId: otherTeam, permission: "editor" }]);
  expect(await Promise.all([outsider, guest].map(accessOf))).toEqual(["editor", "viewer"]);
  // Access through a team is left by leaving the team.
  expect((await guest.tree())[0].canLeave).toBe(false);
  // The higher of two permissions counts.
  await grant(asha, { email: "guest@example.com", permission: "admin" });
  expect(await accessOf(guest)).toBe("admin");

  expect((await grant(asha, { teamId, permission: "editor" })).status).toBe(409);
  // Guest may share this collection, but is not in Payments and must not learn which teams exist.
  expect((await grant(guest, { teamId: 999_999, permission: "viewer" })).status).toBe(404);
  expect((await grant(guest, { teamId, permission: "viewer" })).status).toBe(404);
});

test("only admins share or delete a collection", async () => {
  await grant(asha, { email: "outsider@example.com", permission: "editor" });
  for (const client of [member, viewer, outsider]) {
    expect((await grant(client, { email: "guest@example.com", permission: "viewer" })).status).toBe(403);
    expect((await client.call("get", `/collections/${shared}/permissions`)).status).toBe(403);
    expect((await client.call("delete", `/collections/${shared}`)).status).toBe(403);
  }
  expect((await guest.call("get", `/collections/${shared}/permissions`)).status).toBe(404);
  expect((await grant(asha, { email: "nobody@example.com", permission: "viewer" })).status).toBe(404);

  // Whoever creates a collection in a team is its admin.
  const own = (await member.call("post", "/collections", { name: "Mine", teamId })).body.id;
  expect((await grant(member, { email: "guest@example.com", permission: "viewer" }, own)).status).toBe(200);
  expect((await member.call("delete", `/collections/${own}`)).status).toBe(204);
});

test("people can give up their own access, but not that of others", async () => {
  await grant(asha, { email: "outsider@example.com", permission: "viewer" });
  const list = (await grant(asha, { email: "guest@example.com", permission: "viewer" })).body as any[];
  const idOf = (name: string) => list.find((p) => p.name === name).id;
  expect((await outsider.call("delete", `/collections/${shared}/permissions/${idOf("guest")}`)).status).toBe(403);
  expect((await outsider.call("delete", `/collections/${shared}/permissions/me`)).status).toBe(204);
  expect(await outsider.tree()).toEqual([]);
  expect(await accessOf(guest)).toBe("viewer");
  // Their access comes from the team, so there is nothing of their own to give up.
  expect((await member.call("delete", `/collections/${shared}/permissions/me`)).status).toBe(404);
});

test("a permission of another collection cannot be removed through this one", async () => {
  const other = (await asha.call("post", "/collections", { name: "Other", teamId })).body.id;
  const [given] = (await grant(asha, { email: "outsider@example.com", permission: "viewer" }, other)).body;
  expect((await asha.call("delete", `/collections/${shared}/permissions/${given.id}`)).status).toBe(404);
  expect(await outsider.tree()).toHaveLength(1);
});

test("sharing is audited", async () => {
  await pool.query("DELETE FROM audit_log");
  const [given] = (await grant(asha, { email: "outsider@example.com", permission: "viewer" })).body;
  await asha.call("delete", `/collections/${shared}/permissions/${given.id}`);
  const [rows] = await pool.query<RowDataPacket[]>("SELECT action, entity_id, metadata FROM audit_log ORDER BY id");
  expect(rows).toMatchObject([
    { action: "collection.shared", entity_id: shared, metadata: { permission: "viewer" } },
    { action: "collection.unshared", entity_id: shared, metadata: { permission: "viewer" } },
  ]);
});

test("a team that was given access can still be deleted", async () => {
  const temporary = (await asha.call("post", "/teams", { name: "Temporary" })).body.id;
  await grant(asha, { teamId: temporary, permission: "viewer" });
  expect((await asha.call("delete", `/teams/${temporary}`)).status).toBe(204);
  expect((await asha.call("get", `/collections/${shared}/permissions`)).body).toEqual([]);
});

test("a fork is a separate copy of the newest versions", async () => {
  const folder = await addFolder("Admin");
  const inner = await addFolder("Refunds", folder);
  const id = await addRequest({ folderId: inner });
  await addRequest({ name: "Top" });
  await asha.call("post", `/requests/${id}/versions`, { content: { ...content, method: "PUT" }, comment: "Use PUT", isBreakingChange: true });

  const forked = await viewer.call("post", `/collections/${shared}/fork`, { name: "My orders", teamId: null });
  expect(forked.status).toBe(201);
  const copy = (await viewer.tree()).find((c) => c.id === forked.body.id);
  expect(copy).toMatchObject({ name: "My orders", teamId: null, access: "admin", forkedFromId: shared, folders: [{ name: "Admin", parentId: null }, { name: "Refunds" }] });
  expect(copy.folders[1].parentId).toBe(copy.folders[0].id);
  const saved = copy.requests.find((r: any) => r.name === "Create order");
  expect(saved).toMatchObject({ folderId: copy.folders[1].id, version: 1, method: "PUT" });
  const opened = (await viewer.call("get", `/requests/${saved.id}`)).body;
  expect(opened).toMatchObject({ content: { ...content, method: "PUT" }, version: { comment: "Forked from Orders, version 2", isBreakingChange: false, createdBy: "viewer" } });

  // Neither side changes the other.
  await viewer.call("post", `/requests/${saved.id}/versions`, { content: { ...content, method: "GET" }, comment: "Mine", isBreakingChange: false });
  expect((await asha.call("get", `/requests/${id}`)).body).toMatchObject({ content: { method: "PUT" }, version: { number: 2 } });
  await asha.call("delete", `/collections/${shared}`);
  expect((await viewer.tree()).find((c) => c.id === copy.id)).toMatchObject({ forkedFromId: null, requests: [{}, {}] });
});

test("forking needs read access to the source and the right to add to the team", async () => {
  const fork = (client: Client, teamId: number | null) => client.call("post", `/collections/${shared}/fork`, { name: "F", teamId });
  expect((await fork(outsider, null)).status).toBe(404);
  expect((await fork(viewer, teamId)).status).toBe(403);
  expect((await fork(viewer, otherTeam)).status).toBe(404);
  expect((await fork(member, teamId)).status).toBe(201);
});
