import mysql, { type Pool, type RowDataPacket } from "mysql2/promise";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { pino } from "pino";
import { SMTPServer } from "smtp-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { createDevAuth } from "../src/auth/dev.js";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.js";
import { createSecretBox } from "../src/environments/secret-box.js";
import { createDispatcher } from "../src/notifications/dispatcher.js";
import { createMessenger } from "../src/notifications/messenger.js";
import { createTestDatabase } from "./db.js";

const dev = createDevAuth();
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;
type Client = Awaited<ReturnType<typeof signIn>>;
let owner: Client, admin: Client, member: Client, viewer: Client, outsider: Client;
let teamId: number;
let collectionId: number;
let requestId: number;
let dispatch: () => Promise<number>;
let slack: Server;
let slackAnswer: number;
let posts: { path: string; text: string }[];
let smtp: SMTPServer;
let refuseMail: boolean;
let mails: { to: string[]; text: string }[];

async function signIn(name: string) {
  const token = await dev.issue({ ssoId: name, email: `${name}@example.com`, displayName: name });
  const call = (method: "get" | "post" | "put" | "patch" | "delete", path: string, body?: object) =>
    request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`).send(body);
  return { id: (await call("get", "/me")).body.id as number, email: `${name}@example.com`, call };
}
beforeAll(async () => {
  db = await createTestDatabase();
  await migrate(db.url, MIGRATIONS_DIR);
  pool = mysql.createPool(db.url);
  slack = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    posts.push({ path: req.url!, text: JSON.parse(text).text });
    res.writeHead(slackAnswer, { location: "/elsewhere" }).end(slackAnswer === 200 ? "ok" : "no_service");
  }).listen(0, "127.0.0.1");
  await new Promise((r) => slack.once("listening", r));
  smtp = new SMTPServer({
    authOptional: true,
    disabledCommands: ["STARTTLS"],
    async onData(stream, session, done) {
      let text = "";
      for await (const chunk of stream) text += chunk;
      if (refuseMail) return done(Object.assign(new Error("Mailbox unavailable"), { responseCode: 550 }));
      mails.push({ to: session.envelope.rcptTo.map((r) => r.address), text: text.replaceAll("=\r\n", "").replaceAll("=3D", "=") });
      done();
    },
  });
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
  const messenger = createMessenger({
    slackUrl: `http://127.0.0.1:${(slack.address() as AddressInfo).port}`,
    email: { smtpUrl: `smtp://127.0.0.1:${(smtp.server.address() as AddressInfo).port}`, from: "APIForge <apiforge@example.com>" },
  });
  const secrets = createSecretBox(Buffer.alloc(32).toString("base64"));
  const logger = pino({ level: "silent" });
  dispatch = createDispatcher({ pool, secrets, messenger, appUrl: "https://forge.test", logger });
  app = createApp({
    messenger,
    pool,
    logger,
    verify: dev.verify,
    publicConfig: { authMode: "dev" },
    runnerUrl: "http://127.0.0.1:1", grpcRunnerUrl: "http://127.0.0.1:1",
    secrets,
  });
  [owner, admin, member, viewer, outsider] = [
    await signIn("owner"), await signIn("admin"), await signIn("member"), await signIn("viewer"), await signIn("outsider"),
  ];
});
beforeEach(async () => {
  for (const table of ["collections", "teams", "audit_log"]) await pool.query(`DELETE FROM ${table}`);
  [posts, mails, slackAnswer, refuseMail] = [[], [], 200, false];
  teamId = (await owner.call("post", "/teams", { name: "Payments" })).body.id;
  for (const [who, role] of [[admin, "admin"], [member, "member"], [viewer, "viewer"]] as const) {
    await owner.call("post", `/teams/${teamId}/members`, { email: who.email, role });
  }
  collectionId = (await owner.call("post", "/collections", { name: "Orders", teamId })).body.id;
  requestId = (await owner.call("post", `/collections/${collectionId}/requests`, { name: "Create <order>", folderId: null, content, comment: "First" })).body.id;
});
afterAll(async () => {
  slack.close();
  await new Promise<void>((r) => smtp.close(r));
  await pool.end();
  await db.drop();
});

const content = { method: "GET", url: "https://x.test", params: [], headers: [], auth: { type: "none" }, body: { type: "none" } };
const webhook = (path = "/services/T1/B1/secret1234") => `http://127.0.0.1:${(slack.address() as AddressInfo).port}${path}`;
const addSlack = (by = owner, target = webhook(), team = teamId) => by.call("post", `/teams/${team}/channels`, { type: "slack", target });
const addEmail = (target = "payments@example.com") => owner.call("post", `/teams/${teamId}/channels`, { type: "email", target });
const channels = async () => (await owner.call("get", `/teams/${teamId}/channels`)).body.channels as any[];
const save = (isBreakingChange = true) =>
  member.call("post", `/requests/${requestId}/versions`, { content, comment: "Drop the <b> & c fields", isBreakingChange });
const makeDue = () => pool.query("UPDATE notification_deliveries SET next_attempt_at = NOW() - INTERVAL 1 SECOND WHERE status = 'pending'");

test("a breaking version is announced once, by Slack and email", async () => {
  await addSlack();
  await addEmail();
  await save(false);
  expect(await dispatch()).toBe(0);
  await save();
  expect(await dispatch()).toBe(2);
  expect(await dispatch()).toBe(0);

  const link = `https://forge.test/collections/requests/${requestId}/versions`;
  expect(posts).toEqual([{ path: "/services/T1/B1/secret1234", text: expect.any(String) }]);
  // Slack reads < and & as markup.
  for (const part of ["Create &lt;order&gt;", "Orders", "version 3", "member", "Drop the &lt;b&gt; &amp; c fields", link]) expect(posts[0]!.text).toContain(part);
  expect(mails).toHaveLength(1);
  expect(mails[0]!.to).toEqual(["payments@example.com"]);
  for (const part of ["Subject: Breaking change in Create <order>", "Drop the <b> & c fields", link]) expect(mails[0]!.text).toContain(part);
  expect(await channels()).toMatchObject([{ lastDelivery: { status: "sent", error: null } }, { lastDelivery: { status: "sent" } }]);
});

test("teams that the collection is shared with are told too", async () => {
  const other = (await outsider.call("post", "/teams", { name: "Support" })).body.id;
  await outsider.call("post", `/teams/${other}/members`, { email: owner.email, role: "member" });
  await addSlack(outsider, webhook("/services/T2/B2/other"), other);
  await save();
  expect(await dispatch()).toBe(0);
  // Written directly, as this is about who is told and not about sharing.
  await pool.query("INSERT INTO collection_permissions (collection_id, team_id, permission, granted_by) VALUES (?, ?, 'viewer', ?)", [collectionId, other, owner.id]);
  await save();
  expect(await dispatch()).toBe(1);
  expect(posts.map((p) => p.path)).toEqual(["/services/T2/B2/other"]);
});

test("a failed delivery is tried again, and given up in the end", async () => {
  await addSlack();
  await save();
  slackAnswer = 503;
  expect(await dispatch()).toBe(1);
  expect(await dispatch()).toBe(0); // Not yet.
  expect((await channels())[0].lastDelivery).toMatchObject({ status: "pending", error: expect.stringContaining("503") });
  slackAnswer = 200;
  await makeDue();
  await dispatch();
  expect((await channels())[0].lastDelivery).toMatchObject({ status: "sent", error: null });

  await save();
  slackAnswer = 503;
  for (let i = 0; i < 9; i++) {
    await makeDue();
    await dispatch();
  }
  expect((await channels())[0].lastDelivery.status).toBe("failed");
  expect(posts).toHaveLength(2 + 5);
});

test("an answer that cannot change is not tried again", async () => {
  await addSlack();
  await addEmail();
  await save();
  slackAnswer = 404;
  refuseMail = true;
  await dispatch();
  const list = await channels();
  expect(list).toMatchObject([
    { lastDelivery: { status: "failed", error: expect.stringContaining("404") } },
    { lastDelivery: { status: "failed", error: expect.stringContaining("Mailbox unavailable") } },
  ]);
  expect(JSON.stringify(list)).not.toContain("secret1234");
});

test("redirects are not followed", async () => {
  await addSlack();
  await save();
  slackAnswer = 302;
  await dispatch();
  expect(posts.map((p) => p.path)).toEqual(["/services/T1/B1/secret1234"]);
});

test("two servers do not send the same message twice", async () => {
  await addSlack();
  for (let i = 0; i < 12; i++) await save();
  const sent = await Promise.all([dispatch(), dispatch(), dispatch()]);
  expect(sent.reduce((a, b) => a + b)).toBe(12);
  expect(posts).toHaveLength(12);
});

test("webhooks are stored encrypted and shown only in part", async () => {
  const added = await addSlack();
  expect(added.status).toBe(201);
  expect(await channels()).toEqual([{ id: added.body.id, type: "slack", label: "Slack webhook ending in 1234", isEnabled: true, lastDelivery: null }]);
  await addEmail();
  expect((await channels())[1].label).toBe("payments@example.com");
  const [rows] = await pool.query<RowDataPacket[]>("SELECT target FROM notification_channels");
  for (const { target } of rows) expect(target).toMatch(/^v1\./);
  const [log] = await pool.query<RowDataPacket[]>("SELECT action, metadata FROM audit_log WHERE action LIKE 'channel.%'");
  expect(log).toHaveLength(2);
  expect(JSON.stringify(log)).not.toContain("secret1234");
});

test("only owners and admins manage channels", async () => {
  const { id } = (await addSlack(admin)).body;
  for (const [client, status] of [[member, 403], [viewer, 403], [outsider, 404]] as const) {
    expect((await addSlack(client)).status).toBe(status);
    expect((await client.call("get", `/teams/${teamId}/channels`)).status).toBe(status);
    expect((await client.call("patch", `/teams/${teamId}/channels/${id}`, { isEnabled: false })).status).toBe(status);
    expect((await client.call("post", `/teams/${teamId}/channels/${id}/test`)).status).toBe(status);
    expect((await client.call("delete", `/teams/${teamId}/channels/${id}`)).status).toBe(status);
  }
  const other = (await outsider.call("post", "/teams", { name: "Support" })).body.id;
  expect((await outsider.call("delete", `/teams/${other}/channels/${id}`)).status).toBe(404);
});

test("refuses targets that are not a webhook or an address, and repeats", async () => {
  for (const target of ["https://evil.test/services/a", webhook("/other"), "x", webhook().replace("127", "u@127")]) {
    expect((await addSlack(owner, target)).status).toBe(400);
  }
  expect((await addEmail("not an address")).status).toBe(400);
  await addEmail();
  expect((await addEmail("Payments@example.com")).status).toBe(409);
});

test("a channel can be tested, paused and removed", async () => {
  const { id } = (await addSlack()).body;
  const path = `/teams/${teamId}/channels/${id}`;
  expect((await owner.call("post", `${path}/test`)).status).toBe(204);
  expect(posts[0]!.text).toContain("Payments");
  slackAnswer = 404;
  const failed = await owner.call("post", `${path}/test`);
  expect(failed.status).toBe(502);
  expect(failed.body.error.message).toContain("404");

  // Pausing also drops what was still waiting.
  await save();
  await owner.call("patch", path, { isEnabled: false });
  await save();
  await owner.call("patch", path, { isEnabled: true });
  expect(await dispatch()).toBe(0);
  await save();
  expect((await owner.call("delete", path)).status).toBe(204);
  expect(await dispatch()).toBe(0);
});

test("email needs a mail server", async () => {
  const plain = createMessenger({});
  expect(plain.canEmail).toBe(false);
  expect(plain.isValidTarget("slack", "https://hooks.slack.com/services/T/B/x")).toBe(true);
  await expect(plain.send("email", "a@example.com", { subject: "s", text: "t" })).rejects.toThrow(/mail server/);
});
