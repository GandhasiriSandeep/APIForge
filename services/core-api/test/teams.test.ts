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
let owner: Client, admin: Client, member: Client, viewer: Client, outsider: Client;
let teamId: number;

async function signIn(name: string) {
  const token = await dev.issue({ ssoId: name, email: `${name}@example.com`, displayName: name });
  const call = (method: "get" | "post" | "put" | "patch" | "delete", path: string, body?: object) =>
    request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`).send(body);
  return { id: (await call("get", "/me")).body.id as number, email: `${name}@example.com`, call };
}
const add = (by: Client, who: { email: string }, role: string) => by.call("post", `/teams/${teamId}/members`, { email: who.email, role });
const setRole = (by: Client, who: Client, role: string) => by.call("put", `/teams/${teamId}/members/${who.id}`, { role });
const remove = (by: Client, who: Client) => by.call("delete", `/teams/${teamId}/members/${who.id}`);
const roles = async () => {
  const { body } = await owner.call("get", `/teams/${teamId}`);
  return Object.fromEntries(body.members.map((m: any) => [m.displayName, m.role]));
};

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
  [owner, admin, member, viewer, outsider] = [
    await signIn("owner"), await signIn("admin"), await signIn("member"), await signIn("viewer"), await signIn("outsider"),
  ];
});
beforeEach(async () => {
  for (const table of ["environments", "teams", "audit_log"]) await pool.query(`DELETE FROM ${table}`);
  teamId = (await owner.call("post", "/teams", { name: "Payments" })).body.id;
  await add(owner, admin, "admin");
  await add(owner, member, "member");
  await add(owner, viewer, "viewer");
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

test("the creator owns the team, and members see who is in it", async () => {
  expect((await viewer.call("get", `/teams/${teamId}`)).body).toEqual({
    id: teamId,
    name: "Payments",
    role: "viewer",
    members: [
      { userId: admin.id, email: admin.email, displayName: "admin", role: "admin" },
      { userId: member.id, email: member.email, displayName: "member", role: "member" },
      { userId: owner.id, email: owner.email, displayName: "owner", role: "owner" },
      { userId: viewer.id, email: viewer.email, displayName: "viewer", role: "viewer" },
    ],
  });
  expect((await member.call("get", "/teams")).body).toEqual([{ id: teamId, name: "Payments", role: "member" }]);
});

test("a team is invisible to people outside it", async () => {
  expect((await outsider.call("get", "/teams")).body).toEqual([]);
  expect((await outsider.call("get", `/teams/${teamId}`)).status).toBe(404);
  expect((await outsider.call("patch", `/teams/${teamId}`, { name: "X" })).status).toBe(404);
  expect((await add(outsider, outsider, "owner")).status).toBe(404);
  expect((await outsider.call("delete", `/teams/${teamId}`)).status).toBe(404);
});

test("team names are unique, whatever the script or letter case", async () => {
  const create = async (name: string) => (await outsider.call("post", "/teams", { name })).status;
  expect(await create(" payments ")).toBe(409);
  expect(await create("भुगतान")).toBe(201);
  expect(await create("खोज")).toBe(201);
  expect(await create("!!!")).toBe(400);
  expect(await create("  ")).toBe(400);
});

test("owners and admins can rename a team", async () => {
  expect((await admin.call("patch", `/teams/${teamId}`, { name: "Checkout" })).status).toBe(200);
  expect((await member.call("patch", `/teams/${teamId}`, { name: "Mine" })).status).toBe(403);
  expect((await owner.call("get", `/teams/${teamId}`)).body.name).toBe("Checkout");
  expect((await outsider.call("post", "/teams", { name: "Payments" })).status).toBe(201);
});

test("members and viewers cannot manage people", async () => {
  for (const person of [member, viewer]) {
    expect((await add(person, outsider, "viewer")).status).toBe(403);
    expect((await setRole(person, person, "owner")).status).toBe(403);
    expect((await remove(person, admin)).status).toBe(403);
  }
});

test("admins manage everyone except owners", async () => {
  expect((await add(admin, outsider, "owner")).status).toBe(403);
  expect((await add(admin, outsider, "admin")).status).toBe(201);
  expect((await setRole(admin, member, "admin")).status).toBe(200);
  expect((await setRole(admin, admin, "owner")).status).toBe(403);
  expect((await setRole(admin, owner, "viewer")).status).toBe(403);
  expect((await remove(admin, owner)).status).toBe(403);
  expect((await remove(admin, viewer)).status).toBe(204);
  expect(await roles()).toEqual({ owner: "owner", admin: "admin", member: "admin", outsider: "admin" });
});

test("anyone can leave, but a team keeps at least one owner", async () => {
  expect((await remove(viewer, viewer)).status).toBe(204);
  expect((await remove(owner, owner)).status).toBe(409);
  expect((await setRole(owner, owner, "admin")).status).toBe(409);
  await setRole(owner, admin, "owner");
  expect((await remove(owner, owner)).status).toBe(204);
  expect((await owner.call("get", `/teams/${teamId}`)).status).toBe(404);
});

test("two owners leaving at once cannot leave the team without one", async () => {
  await setRole(owner, admin, "owner");
  const results = await Promise.all([remove(owner, owner), remove(admin, admin)]);
  expect(results.map((r) => r.status).sort()).toEqual([204, 409]);
});

test("explains why someone cannot be added", async () => {
  const unknown = await add(owner, { email: "new@example.com" }, "member");
  expect(unknown.status).toBe(404);
  expect(unknown.body.error).toMatchObject({ code: "unknown_user", message: expect.stringContaining("sign in") });
  expect((await add(owner, { email: "MEMBER@example.com" }, "viewer")).status).toBe(409);
  expect((await setRole(owner, outsider, "viewer")).status).toBe(404);
  expect((await add(owner, outsider, "king")).status).toBe(400);
});

test("only an owner can delete a team, and only once it is empty of environments", async () => {
  const env = (await member.call("post", "/environments", { name: "Staging", scope: "team", teamId })).body.id;
  expect((await admin.call("delete", `/teams/${teamId}`)).status).toBe(403);
  const blocked = await owner.call("delete", `/teams/${teamId}`);
  expect(blocked.status).toBe(409);
  expect(blocked.body.error.message).toMatch(/environments/);
  await owner.call("delete", `/environments/${env}`);
  expect((await owner.call("delete", `/teams/${teamId}`)).status).toBe(204);
  expect((await member.call("get", "/teams")).body).toEqual([]);
});

test("leaving a team ends access to its environments", async () => {
  await member.call("post", "/environments", { name: "Staging", scope: "team", teamId });
  expect((await member.call("get", "/environments")).body).toHaveLength(1);
  await remove(owner, member);
  expect((await member.call("get", "/environments")).body).toEqual([]);
});

test("changes to who is in a team are audited", async () => {
  await pool.query("DELETE FROM audit_log");
  await add(owner, outsider, "viewer");
  await setRole(owner, outsider, "member");
  await remove(outsider, outsider);
  await add(owner, member, "viewer"); // Refused: already a member.
  const [rows] = await pool.query<RowDataPacket[]>("SELECT actor_id, action, entity_type, entity_id, metadata FROM audit_log ORDER BY id");
  const entry = (actor: Client, action: string, extra: object) => ({
    actor_id: actor.id, action, entity_type: "team", entity_id: teamId, metadata: { userId: outsider.id, ...extra },
  });
  expect(rows).toEqual([
    entry(owner, "team.member_added", { role: "viewer" }),
    entry(owner, "team.role_changed", { from: "viewer", to: "member" }),
    entry(outsider, "team.member_removed", { role: "member" }),
  ]);
});

test("creating, renaming and deleting a team is audited", async () => {
  await pool.query("DELETE FROM audit_log");
  const { id } = (await owner.call("post", "/teams", { name: "Short-lived" })).body;
  await owner.call("patch", `/teams/${id}`, { name: "Renamed" });
  await owner.call("patch", `/teams/${id}`, { name: "Payments" }); // Refused: the name is taken.
  await owner.call("delete", `/teams/${id}`);
  const [rows] = await pool.query<RowDataPacket[]>("SELECT action, entity_id, team_id, entity_name, metadata FROM audit_log ORDER BY id");
  const entry = (action: string, entity_name: string, metadata = {}) => ({ action, entity_id: id, team_id: id, entity_name, metadata });
  expect(rows).toEqual([entry("team.created", "Short-lived"), entry("team.renamed", "Short-lived", { to: "Renamed" }), entry("team.deleted", "Renamed")]);
});
