import mysql, { type Pool } from "mysql2/promise";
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
  for (const table of ["collections", "environments", "audit_log"]) await pool.query(`DELETE FROM ${table}`);
  shared = (await asha.call("post", "/collections", { name: "Orders", teamId })).body.id;
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

const postman = {
  info: { name: "Shop", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
  item: [
    { name: "Admin", item: [{ name: "Refund", request: { method: "POST", url: "{{base}}/refunds" } }] },
    { name: "Ping", request: { url: "{{base}}/ping", auth: { type: "oauth2" } } },
  ],
  variable: [{ key: "base", value: "https://x.test" }, { key: "token", value: "hunter2", type: "secret" }],
};

type Entry = { action: string; actor: string; subject: string | null; details: Record<string, any> };
const activity = async (query = "", by = asha) => (await by.call("get", `/teams/${teamId}/activity${query}`)).body.entries as Entry[];
/** The newest entries first, in short. */
const recent = async (query = "") => (await activity(query)).map((e) => [e.action, e.subject, e.details]);

test("only owners and admins of a team see its activity", async () => {
  expect((await viewer.call("get", `/teams/${teamId}/activity`)).status).toBe(403);
  expect((await outsider.call("get", `/teams/${teamId}/activity`)).status).toBe(404);
  const [entry] = await activity();
  expect(entry).toEqual({ id: expect.any(Number), at: expect.stringMatching(/Z$/), action: "collection.created", actor: "asha", subject: "Orders", details: {} });
});

test("what happens to collections is recorded, and stays after they are deleted", async () => {
  await asha.call("patch", `/collections/${shared}`, { name: "Orders v2" });
  const folder = await addFolder("Admin");
  const id = await addRequest({ folderId: folder });
  await asha.call("get", `/collections/${shared}/export`);
  await asha.call("post", `/collections/${shared}/fork`, { name: "Copy", teamId: null });
  await asha.call("delete", `/requests/${id}`);
  await asha.call("delete", `/folders/${folder}`);
  await asha.call("delete", `/collections/${shared}`);
  expect(await recent()).toEqual([
    ["collection.deleted", "Orders v2", {}],
    ["collection.folder_deleted", "Orders v2", { folder: "Admin" }],
    ["collection.request_deleted", "Orders v2", { request: "Create order" }],
    ["collection.forked", "Orders v2", { as: "Copy" }],
    ["collection.exported", "Orders v2", {}],
    ["collection.renamed", "Orders", { to: "Orders v2" }],
    ["collection.created", "Orders", {}],
  ]);
});

test("an import is recorded with its environment", async () => {
  await asha.call("post", "/collections/import", { teamId, file: JSON.stringify(postman) });
  expect((await recent()).slice(0, 2)).toEqual([
    ["environment.created", postman.info.name, {}],
    ["collection.created", postman.info.name, { importedFrom: "Postman" }],
  ]);
});

test("a change to an environment names the variables but not their values", async () => {
  const env = (await asha.call("post", "/environments", { name: "Staging", scope: "team", teamId })).body.id;
  const save = (name: string, variables: object[]) => asha.call("put", `/environments/${env}`, { name, variables });
  const first = await save("Staging", [{ key: "host", value: "a.test", isSecret: false }, { key: "token", value: "hunter2", isSecret: true }, { key: "old", value: "1", isSecret: false }]);
  const ids = Object.fromEntries(first.body.variables.map((v: any) => [v.key, v.id]));
  await save("Staging EU", [{ id: ids.host, key: "host", value: "b.test", isSecret: false }, { id: ids.token, key: "token", isSecret: true }, { key: "extra", value: "2", isSecret: false }]);
  // Saved without a change.
  const now = (await asha.call("get", "/environments")).body.find((e: any) => e.id === env).variables;
  await save("Staging EU", now.map((v: any) => ({ id: v.id, key: v.key, isSecret: v.isSecret, ...(v.isSecret ? {} : { value: v.value }) })));
  await asha.call("delete", `/environments/${env}`);
  const entries = await recent();
  expect(entries.slice(0, 4)).toEqual([
    ["environment.deleted", "Staging EU", {}],
    ["environment.changed", "Staging", { renamedTo: "Staging EU", added: ["extra"], changed: ["host"], removed: ["old"] }],
    ["environment.changed", "Staging", { added: ["host", "token", "old"], changed: [], removed: [] }],
    ["environment.created", "Staging", {}],
  ]);
  expect(JSON.stringify(entries)).not.toMatch(/hunter2|b\.test/);
});

test("people and teams are shown by name", async () => {
  await asha.call("post", `/collections/${shared}/permissions`, { email: "outsider@example.com", permission: "editor" });
  await asha.call("post", `/teams/${teamId}/members`, { email: "outsider@example.com", role: "member" });
  await outsider.call("delete", `/teams/${teamId}/members/${(await outsider.call("get", "/me")).body.id}`);
  expect(await recent()).toEqual([
    ["team.member_removed", "Payments", { person: "outsider", role: "member", self: true }],
    ["team.member_added", "Payments", { person: "outsider", role: "member" }],
    ["collection.shared", "Orders", { person: "outsider", permission: "editor" }],
    ["collection.created", "Orders", {}],
  ]);
});

test("the use of secrets is listed on its own", async () => {
  const env = (await asha.call("post", "/environments", { name: "Staging", scope: "team", teamId })).body.id;
  await asha.call("put", `/environments/${env}`, { name: "Staging", variables: [{ key: "token", value: "hunter2", isSecret: true }] });
  await asha.call("post", "/runs", { method: "GET", url: "https://x.test/{{token}}", headers: [], auth: { type: "none" }, body: { type: "none" }, environments: { personalId: null, teamId: env } });
  expect((await recent()).some(([action]) => action === "secret.used")).toBe(false);
  expect(await recent("?show=secrets")).toEqual([["secret.used", "Staging", { keys: ["token"], method: "GET", host: "x.test" }]]);
});

test("long lists come in pages", async () => {
  for (let i = 0; i < 60; i++) await pool.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, team_id, metadata) SELECT id, 'team.renamed', 'team', ?, ?, JSON_OBJECT('to', ?) FROM users WHERE display_name = 'asha'", [teamId, teamId, `T${i}`]);
  const first = (await asha.call("get", `/teams/${teamId}/activity`)).body;
  expect(first.entries).toHaveLength(50);
  const second = (await asha.call("get", `/teams/${teamId}/activity?before=${first.nextBefore}`)).body;
  expect(second.entries).toHaveLength(11);
  expect(second.nextBefore).toBeNull();
});

test("platform administrators see everything, others only their teams", async () => {
  await outsider.call("post", "/collections", { name: "Private", teamId: null });
  expect((await recent()).map(([, subject]) => subject)).toEqual(["Orders"]);
  expect((await asha.call("get", "/activity")).status).toBe(403);
  await pool.query("UPDATE users SET is_platform_admin = TRUE WHERE display_name = 'viewer'");
  const all = (await viewer.call("get", "/activity")).body.entries as Entry[];
  await pool.query("UPDATE users SET is_platform_admin = FALSE");
  expect(all.map((e) => [e.actor, e.subject])).toEqual([["outsider", "Private"], ["asha", "Orders"]]);
});
