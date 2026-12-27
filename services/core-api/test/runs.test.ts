import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import mysql, { type Pool } from "mysql2/promise";
import { pino } from "pino";
import request from "supertest";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { createApp } from "../src/app.js";
import { createDevAuth } from "../src/auth/dev.js";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.js";
import { createSecretBox } from "../src/environments/secret-box.js";
import { createTestDatabase } from "./db.js";

const dev = createDevAuth();
const secrets = createSecretBox(Buffer.alloc(32).toString("base64"));
let db: Awaited<ReturnType<typeof createTestDatabase>>;
let pool: Pool;
let token: string;
let runner: Server | undefined;

beforeAll(async () => {
  db = await createTestDatabase();
  await migrate(db.url, MIGRATIONS_DIR);
  pool = mysql.createPool(db.url);
  token = await dev.issue({ ssoId: "s1", email: "a@example.com", displayName: null });
});
afterEach(() => {
  runner?.closeAllConnections();
  runner?.close();
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

async function appWithRunner(handler: RequestListener) {
  runner = createServer(handler).listen(0, "127.0.0.1");
  await new Promise((r) => runner!.once("listening", r));
  return app(`http://127.0.0.1:${(runner.address() as AddressInfo).port}`);
}
const app = (runnerUrl: string) =>
  createApp({ pool, logger: pino({ level: "silent" }), verify: dev.verify, publicConfig: { authMode: "dev" }, runnerUrl, grpcRunnerUrl: "http://127.0.0.1:1", secrets });
const body = { method: "GET", url: "https://x.test/", headers: [], auth: { type: "bearer", token: "t" }, body: { type: "none" } };

test("sends the composed request to the runner and returns its answer", async () => {
  let received: unknown;
  const target = await appWithRunner(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    received = { path: req.url, authorization: req.headers.authorization, body: JSON.parse(text) };
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ outcome: "response", status: 418 }));
  });
  const res = await request(target).post("/api/v1/runs").set("Authorization", `Bearer ${token}`).send(body);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ outcome: "response", status: 418 });
  // The user's own APIForge token must stay here.
  expect(received).toEqual({
    path: "/execute",
    authorization: undefined,
    body: { method: "GET", url: "https://x.test/", headers: [{ key: "Authorization", value: "Bearer t" }] },
  });
});

test("needs a signed-in user", async () => {
  expect((await request(app("http://127.0.0.1:1")).post("/api/v1/runs").send(body)).status).toBe(401);
});

test("says so when the runner is down or broken", async () => {
  const send = (target: ReturnType<typeof app>) => request(target).post("/api/v1/runs").set("Authorization", `Bearer ${token}`).send(body);
  const down = await send(app("http://127.0.0.1:1"));
  expect(down.status).toBe(502);
  expect(down.body.error.code).toBe("runner_unavailable");
  expect((await send(await appWithRunner((_req, res) => res.writeHead(500).end("oops")))).status).toBe(502);
});

test("rejects an unknown auth type", async () => {
  const res = await request(app("http://127.0.0.1:1"))
    .post("/api/v1/runs")
    .set("Authorization", `Bearer ${token}`)
    .send({ ...body, auth: { type: "magic" } });
  expect(res.status).toBe(400);
});

test("a cancelled run is cancelled at the runner too", async () => {
  const arrived = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const target = await appWithRunner((req, res) => {
    req.resume();
    arrived.resolve();
    res.on("close", () => closed.resolve());
  });
  const before = (await request(target).get("/api/v1/history").set("Authorization", `Bearer ${token}`)).body.entries.length;
  const server = target.listen(0);
  const cancel = new AbortController();
  const running = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/runs`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: cancel.signal,
  });
  await arrived.promise;
  cancel.abort();
  await expect(running).rejects.toThrow();
  await closed.promise;
  server.close();
  // It may have reached its target, so history has to show it.
  await expect.poll(async () => (await request(target).get("/api/v1/history").set("Authorization", `Bearer ${token}`)).body.entries.length).toBe(before + 1);
});
