import mysql, { type Pool, type RowDataPacket } from "mysql2/promise";
import { pino } from "pino";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { createDevAuth } from "../src/auth/dev.js";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.js";
import { createSecretBox } from "../src/environments/secret-box.js";
import { createTestDatabase } from "./db.js";

const logger = pino({ level: "silent" });
const dev = createDevAuth();
const secrets = createSecretBox(Buffer.alloc(32).toString("base64"));
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let pool: Pool;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  db = await createTestDatabase();
  await migrate(db.url, MIGRATIONS_DIR);
  pool = mysql.createPool(db.url);
  app = createApp({ pool, logger, verify: dev.verify, publicConfig: { authMode: "dev" }, runnerUrl: "http://127.0.0.1:1", grpcRunnerUrl: "http://127.0.0.1:1", secrets, issueDevToken: dev.issue });
});
beforeEach(() => pool.query("DELETE FROM users"));
afterAll(async () => {
  await pool.end();
  await db.drop();
});

const me = async (identity: { ssoId: string; email: string; displayName: string | null }) =>
  request(app).get("/api/v1/me").set("Authorization", `Bearer ${await dev.issue(identity)}`);
const asha = { ssoId: "s1", email: "asha@example.com", displayName: "Asha" };

test("health answers without touching the database", async () => {
  const broken = createApp({
    pool: mysql.createPool("mysql://nobody@127.0.0.1:1/none"),
    logger,
    verify: dev.verify,
    publicConfig: { authMode: "dev" }, runnerUrl: "http://127.0.0.1:1", grpcRunnerUrl: "http://127.0.0.1:1", secrets,
  });
  expect((await request(broken).get("/health")).status).toBe(200);
  expect((await request(broken).get("/ready")).status).toBe(503);
  expect((await request(app).get("/ready")).status).toBe(200);
});

test("/me rejects a missing or bad token", async () => {
  expect((await request(app).get("/api/v1/me")).status).toBe(401);
  const bad = await request(app).get("/api/v1/me").set("Authorization", "Bearer nope");
  expect(bad.status).toBe(401);
  expect(bad.body).toEqual({ error: { code: "unauthenticated", message: expect.any(String) } });
});

test("the first request creates the user and later ones reuse it", async () => {
  const first = await me(asha);
  expect(first.status).toBe(200);
  expect(first.body).toEqual({
    id: expect.any(Number),
    email: "asha@example.com",
    displayName: "Asha",
    avatarUrl: null,
    isPlatformAdmin: false,
  });
  expect((await me(asha)).body.id).toBe(first.body.id);
});

test("a changed name or email in SSO is copied over", async () => {
  const before = await me(asha);
  const after = await me({ ...asha, email: "asha.k@example.com", displayName: "Asha K" });
  expect(after.body).toMatchObject({ id: before.body.id, email: "asha.k@example.com", displayName: "Asha K" });
});

test("a token without a name does not erase the stored one", async () => {
  await me(asha);
  expect((await me({ ...asha, displayName: null })).body.displayName).toBe("Asha");
});

test("a different SSO id cannot take over an account by email", async () => {
  await me(asha);
  const other = await me({ ssoId: "s2", email: "asha@example.com", displayName: "Someone else" });
  expect(other.status).toBe(409);
  expect(other.body.error.code).toBe("email_in_use");
  const [rows] = await pool.query<RowDataPacket[]>("SELECT sso_id, display_name FROM users");
  expect(rows).toEqual([{ sso_id: "s1", display_name: "Asha" }]);
});

test("simultaneous first requests create one user", async () => {
  const responses = await Promise.all(Array.from({ length: 8 }, () => me(asha)));
  expect(responses.map((r) => r.status)).toEqual(Array(8).fill(200));
  expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
});

test("the web app can read its sign-in settings before signing in", async () => {
  const res = await request(app).get("/api/v1/config");
  expect(res.body).toEqual({ authMode: "dev" });
});

test("dev sign-in issues a working token", async () => {
  const res = await request(app).post("/api/v1/dev/token").send({ email: "dev@example.com", name: "Dev" });
  expect(res.status).toBe(200);
  const who = await request(app).get("/api/v1/me").set("Authorization", `Bearer ${res.body.token}`);
  expect(who.body).toMatchObject({ email: "dev@example.com", displayName: "Dev" });
});

test("dev sign-in validates its input", async () => {
  const res = await request(app).post("/api/v1/dev/token").send({ email: "not-an-email" });
  expect(res.status).toBe(400);
  expect(res.body.error.code).toBe("invalid_request");
});

test("dev sign-in does not exist when no issuer is given", async () => {
  const prod = createApp({ pool, logger, verify: dev.verify, publicConfig: { authMode: "sso", ssoLoginUrl: "https://x" }, runnerUrl: "http://127.0.0.1:1", grpcRunnerUrl: "http://127.0.0.1:1", secrets });
  const post = () => request(prod).post("/api/v1/dev/token").send({ email: "dev@example.com" });
  expect((await post()).status).toBe(401);
  const res = await post().set("Authorization", `Bearer ${await dev.issue(asha)}`);
  expect(res.status).toBe(404);
  expect(res.body.error.code).toBe("not_found");
});

test("malformed JSON is a 400, not a 500", async () => {
  const res = await request(app).post("/api/v1/dev/token").set("Content-Type", "application/json").send("{oops");
  expect(res.status).toBe(400);
  expect(res.body.error.code).toBe("invalid_request");
});

test("unexpected errors do not leak details", async () => {
  const failing = createApp({
    pool: mysql.createPool("mysql://nobody@127.0.0.1:1/none"),
    logger,
    verify: dev.verify,
    publicConfig: { authMode: "dev" }, runnerUrl: "http://127.0.0.1:1", grpcRunnerUrl: "http://127.0.0.1:1", secrets,
  });
  const res = await request(failing).get("/api/v1/me").set("Authorization", `Bearer ${await dev.issue(asha)}`);
  expect(res.status).toBe(500);
  expect(res.body).toEqual({ error: { code: "internal", message: "Something went wrong" } });
});
