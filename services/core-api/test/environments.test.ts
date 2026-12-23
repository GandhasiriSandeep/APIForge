import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import mysql, { type Pool, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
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
let runner: Server;
let sent: any;
let reply: unknown;
let teamId: number;
type Client = Awaited<ReturnType<typeof signIn>>;
let asha: Client, ben: Client, viewer: Client, admin: Client;

async function signIn(name: string) {
  const token = await dev.issue({ ssoId: name, email: `${name}@example.com`, displayName: name });
  const call = (method: "get" | "post" | "put" | "delete", path: string, body?: object) =>
    request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`).send(body);
  const id = (await call("get", "/me")).body.id as number;
  return {
    id,
    call,
    create: async (body: object) => (await call("post", "/environments", body)).body.id as number,
    list: async () => (await call("get", "/environments")).body as any[],
    run: (url: string, environments: object = {}, extra: object = {}) =>
      call("post", "/runs", { method: "GET", url, headers: [], auth: { type: "none" }, body: { type: "none" }, environments, ...extra }),
  };
}

beforeAll(async () => {
  db = await createTestDatabase();
  await migrate(db.url, MIGRATIONS_DIR);
  pool = mysql.createPool(db.url);
  runner = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    sent = JSON.parse(text);
    res.setHeader("content-type", "application/json").end(JSON.stringify(reply ?? { outcome: "response", url: sent.url, status: 200 }));
  }).listen(0, "127.0.0.1");
  await new Promise((r) => runner.once("listening", r));
  app = createApp({
    pool,
    logger: pino({ level: "silent" }),
    verify: dev.verify,
    publicConfig: { authMode: "dev" },
    runnerUrl: `http://127.0.0.1:${(runner.address() as AddressInfo).port}`,
    grpcRunnerUrl: "http://127.0.0.1:1",
    secrets: createSecretBox(randomBytes(32).toString("base64")),
  });
  [asha, ben, viewer, admin] = [await signIn("asha"), await signIn("ben"), await signIn("viewer"), await signIn("admin")];
  await pool.query("UPDATE users SET is_platform_admin = TRUE WHERE id = ?", [admin.id]);
  const [team] = await pool.query<ResultSetHeader>("INSERT INTO teams (name, slug, created_by) VALUES ('Payments', 'payments', ?)", [asha.id]);
  teamId = team.insertId;
  await pool.query("INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, 'member'), (?, ?, 'viewer')", [teamId, asha.id, teamId, viewer.id]);
});
beforeEach(async () => {
  reply = undefined;
  sent = undefined;
  await pool.query("DELETE FROM environments");
  await pool.query("DELETE FROM audit_log");
});
afterAll(async () => {
  runner.close();
  await pool.end();
  await db.drop();
});

const v = (key: string, value: string, isSecret = false) => ({ key, value, isSecret });
const fill = (c: Client, id: number, variables: object[], name = "Env") => c.call("put", `/environments/${id}`, { name, variables });

test("creates, fills, lists and deletes a personal environment", async () => {
  const id = await asha.create({ name: "Mine", scope: "personal" });
  const saved = await fill(asha, id, [v("host", "x.test"), v("empty", "")], "Mine 2");
  expect(saved.status).toBe(200);
  expect(await asha.list()).toEqual([
    {
      id, name: "Mine 2", scope: "personal", teamId: null, teamName: null, canEdit: true,
      variables: [
        { id: expect.any(Number), key: "host", value: "x.test", isSecret: false },
        { id: expect.any(Number), key: "empty", value: "", isSecret: false },
      ],
    },
  ]);
  expect((await asha.call("delete", `/environments/${id}`)).status).toBe(204);
  expect(await asha.list()).toEqual([]);
});

test("other people cannot see, change, delete or use a personal environment", async () => {
  const id = await asha.create({ name: "Mine", scope: "personal" });
  expect(await ben.list()).toEqual([]);
  expect((await fill(ben, id, [])).status).toBe(404);
  expect((await ben.call("delete", `/environments/${id}`)).status).toBe(404);
  expect((await ben.run("https://x.test", { personalId: id })).status).toBe(404);
});

test("team environments: members edit, viewers only use, others see nothing", async () => {
  const id = await asha.create({ name: "Staging", scope: "team", teamId });
  await fill(asha, id, [v("host", "s.test")]);
  expect(await viewer.list()).toMatchObject([{ teamName: "Payments", canEdit: false }]);
  expect((await fill(viewer, id, [])).status).toBe(403);
  expect((await viewer.call("delete", `/environments/${id}`)).status).toBe(403);
  expect((await viewer.run("https://{{host}}", { teamId: id })).status).toBe(200);
  expect(await ben.list()).toEqual([]);
  expect((await ben.run("https://{{host}}", { teamId: id })).status).toBe(404);
  expect((await viewer.call("post", "/environments", { name: "N", scope: "team", teamId })).status).toBe(403);
  expect((await ben.call("post", "/environments", { name: "N", scope: "team", teamId })).status).toBe(404);
  expect((await asha.call("post", "/environments", { name: "N", scope: "team" })).status).toBe(400);
});

test("one global environment, kept by platform admins", async () => {
  expect((await asha.call("post", "/environments", { name: "G", scope: "global" })).status).toBe(403);
  const id = await admin.create({ name: "Global", scope: "global" });
  expect((await admin.call("post", "/environments", { name: "G2", scope: "global" })).status).toBe(409);
  expect(await ben.list()).toMatchObject([{ id, scope: "global", canEdit: false }]);
  expect((await fill(ben, id, [])).status).toBe(403);
  expect((await fill(admin, id, [])).status).toBe(200);
});

test("lists the teams a person can add environments to", async () => {
  expect((await asha.call("get", "/teams")).body).toEqual([{ id: teamId, name: "Payments", role: "member" }]);
  expect((await ben.call("get", "/teams")).body).toEqual([]);
});

test("a secret is stored encrypted and never returned", async () => {
  const id = await asha.create({ name: "E", scope: "personal" });
  const saved = await fill(asha, id, [v("token", "hunter2", true)]);
  expect(saved.body.variables).toEqual([{ id: expect.any(Number), key: "token", value: null, isSecret: true }]);
  expect(JSON.stringify(await asha.list())).not.toContain("hunter2");
  const [rows] = await pool.query<RowDataPacket[]>("SELECT var_value FROM environment_variables");
  expect(rows[0]!.var_value).not.toContain("hunter2");
  await asha.run("https://x.test?t={{token}}", { personalId: id });
  expect(sent.url).toBe("https://x.test?t=hunter2");
});

test("a secret survives edits that leave its value out, also when renamed", async () => {
  const id = await asha.create({ name: "E", scope: "personal" });
  const [secret, plain] = (await fill(asha, id, [v("token", "hunter2", true), v("a", "1")])).body.variables;
  // Swapping two names must not trip the unique key.
  await fill(asha, id, [{ id: secret.id, key: "a", isSecret: true }, { id: plain.id, key: "token", value: "2", isSecret: false }]);
  await asha.run("https://x.test/{{a}}/{{token}}", { personalId: id });
  expect(sent.url).toBe("https://x.test/hunter2/2");
});

test("a secret cannot be revealed by unmarking it or by borrowing its id", async () => {
  const mine = await asha.create({ name: "E", scope: "personal" });
  const [secret] = (await fill(asha, mine, [v("token", "hunter2", true)])).body.variables;
  expect((await fill(asha, mine, [{ id: secret.id, key: "token", isSecret: false }])).status).toBe(400);
  const bens = await ben.create({ name: "E", scope: "personal" });
  expect((await fill(ben, bens, [{ id: secret.id, key: "token", isSecret: true }])).status).toBe(400);
  expect((await fill(ben, bens, [{ id: secret.id, key: "token", value: "x", isSecret: false }])).status).toBe(200);
  await asha.run("https://x.test/{{token}}", { personalId: mine });
  expect(sent.url).toBe("https://x.test/hunter2");
});

test("rejects bad and repeated names, and changes nothing", async () => {
  const id = await asha.create({ name: "E", scope: "personal" });
  await fill(asha, id, [v("keep", "1")]);
  for (const bad of [[v("a b", "1")], [v("", "1")], [v("x", "1"), v("x", "2")], [{ key: "s", isSecret: true }]]) {
    expect((await fill(asha, id, bad)).status).toBe(400);
  }
  expect((await fill(asha, id, [v("Case", "1"), v("case", "2")])).status).toBe(200);
});

test("personal wins over team, and team over global", async () => {
  const g = await admin.create({ name: "G", scope: "global" });
  const t = await asha.create({ name: "T", scope: "team", teamId });
  const p = await asha.create({ name: "P", scope: "personal" });
  await fill(admin, g, [v("a", "g"), v("b", "g"), v("c", "g")]);
  await fill(asha, t, [v("a", "t"), v("b", "t")]);
  await fill(asha, p, [v("a", "p")]);
  await asha.run("https://x.test/{{a}}{{b}}{{c}}", { personalId: p, teamId: t });
  expect(sent.url).toBe("https://x.test/ptg");
  await asha.run("https://x.test/{{a}}", {});
  expect(sent.url).toBe("https://x.test/g");
});

test("a missing variable stops the request", async () => {
  const res = await asha.run("https://{{host}}/");
  expect(res.status).toBe(400);
  expect(res.body.error).toMatchObject({ code: "unresolved_variables", message: expect.stringContaining("host") });
  expect(sent).toBeUndefined();
});

test("using a secret is audited, without its value", async () => {
  const id = await asha.create({ name: "E", scope: "personal" });
  await fill(asha, id, [v("token", "hunter2", true), v("other", "x", true)]);
  await asha.run("x.test:81/?t={{token}}", { personalId: id });
  await asha.run("https://x.test/", { personalId: id });
  const [rows] = await pool.query<RowDataPacket[]>("SELECT actor_id, action, entity_type, entity_id, metadata FROM audit_log WHERE action = 'secret.used'");
  expect(rows).toEqual([
    { actor_id: asha.id, action: "secret.used", entity_type: "environment", entity_id: id, metadata: { keys: ["token"], method: "GET", host: "x.test:81" } },
  ]);
});

test("the final URL and error text do not give a secret away", async () => {
  const id = await asha.create({ name: "E", scope: "personal" });
  await fill(asha, id, [v("token", "hunter2", true)]);
  const ok = await asha.run("https://x.test/?t={{token}}", { personalId: id });
  expect(ok.body.url).toBe("https://x.test/?t=••••••••");
  reply = { outcome: "error", code: "invalid_request", message: '"hunter2" is not a valid URL', timeMs: 1 };
  expect((await asha.run("{{token}}", { personalId: id })).body.message).toBe('"••••••••" is not a valid URL');
});
