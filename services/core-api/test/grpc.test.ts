import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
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
let runner: Server;
let sent: { path: string; body: any }[];
let reply: object;
let call: (method: "get" | "post" | "put", path: string, body?: object) => request.Test;
let environments: { personalId: number };

const protos = [{ name: "users.proto", content: 'syntax = "proto3";' }];
const base = {
  method: "GRPC",
  url: "{{host}}:443",
  headers: [{ key: "x-tenant", value: "in" }],
  auth: { type: "bearer", token: "{{token}}" },
  body: { type: "json", content: '{"id": "{{id}}", "t": "{{token}}"}' },
  grpc: { service: "acme.Users", method: "Get", protos },
};
const answer = {
  outcome: "response", protocol: "grpc", status: 5, statusText: "NOT_FOUND", message: "no user for s3cret", headers: [],
  body: { encoding: "utf8", data: "" }, truncated: false, sizeBytes: 0, timeMs: 5, url: "api.x.test:443", redirects: 0,
};

beforeAll(async () => {
  db = await createTestDatabase();
  await migrate(db.url, MIGRATIONS_DIR);
  pool = mysql.createPool(db.url);
  runner = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    sent.push({ path: req.url!, body: JSON.parse(text) });
    res.setHeader("content-type", "application/json").end(JSON.stringify(reply));
  }).listen(0, "127.0.0.1");
  await new Promise((r) => runner.once("listening", r));
  app = createApp({
    pool,
    logger: pino({ level: "silent" }),
    verify: dev.verify,
    publicConfig: { authMode: "dev" },
    runnerUrl: "http://127.0.0.1:1",
    grpcRunnerUrl: `http://127.0.0.1:${(runner.address() as AddressInfo).port}`,
    secrets: createSecretBox(Buffer.alloc(32).toString("base64")),
  });
  const token = await dev.issue({ ssoId: "asha", email: "asha@example.com", displayName: "asha" });
  call = (method, path, body) => request(app)[method](`/api/v1${path}`).set("Authorization", `Bearer ${token}`).send(body);
  const { id } = (await call("post", "/environments", { name: "Staging", scope: "personal" })).body;
  const variables = [
    { key: "host", value: "api.x.test", isSecret: false },
    { key: "id", value: "7", isSecret: false },
    { key: "token", value: "s3cret", isSecret: true },
  ];
  await call("put", `/environments/${id}`, { name: "Staging", variables }).expect(200);
  environments = { personalId: id };
});
beforeEach(() => {
  sent = [];
  reply = answer;
});
afterAll(async () => {
  runner.close();
  await pool.end();
  await db.drop();
});

const latest = async () => {
  const { entries } = (await call("get", "/history")).body;
  return { entry: entries[0], details: (await call("get", `/history/${entries[0].id}`)).body };
};
const secretUses = async () => {
  const [rows] = await pool.query<RowDataPacket[]>("SELECT metadata FROM audit_log WHERE action = 'secret.used' ORDER BY id");
  return rows.map((r) => r.metadata);
};

test("a gRPC request goes to the gRPC runner with its variables filled in", async () => {
  const res = await call("post", "/runs", { ...base, environments });
  expect(res.status).toBe(200);
  expect(sent).toEqual([{
    path: "/execute",
    body: {
      url: "api.x.test:443",
      headers: [{ key: "x-tenant", value: "in" }, { key: "Authorization", value: "Bearer s3cret" }],
      service: "acme.Users", method: "Get", protos,
      message: '{"id": "7", "t": "s3cret"}',
    },
  }]);
  expect(res.body).toMatchObject({ status: 5, statusText: "NOT_FOUND", message: "no user for ••••••••" });
  expect((await secretUses()).at(-1)).toMatchObject({ keys: ["token"], method: "GRPC", host: "api.x.test:443" });
});

test("history shows the method that was called and can send it again", async () => {
  await call("post", "/runs", { ...base, environments });
  const { entry, details } = await latest();
  expect(entry).toMatchObject({ method: "GRPC", url: "api.x.test:443/acme.Users/Get", status: 5, timeMs: 5 });
  expect(details.request).toEqual(base);
  expect(details.result.message).toBe("no user for ••••••••");
  expect(JSON.stringify(details)).not.toContain("s3cret");

  await call("post", "/runs", { ...base, grpc: { ...base.grpc, protos: [{ name: "big.proto", content: "x".repeat(300_000) }] }, environments });
  const long = (await latest()).details;
  expect(long.leftOut).toEqual(["protos"]);
  expect(long.request.grpc).toEqual({ ...base.grpc, protos: [] });
});

test("an API key is always metadata, as gRPC has no query string", async () => {
  await call("post", "/runs", { ...base, url: "h:1", body: { type: "none" }, auth: { type: "apikey", key: "x-key", value: "k", in: "query" } });
  expect(sent[0]!.body).toMatchObject({ url: "h:1", message: "", headers: [{ key: "x-tenant", value: "in" }, { key: "x-key", value: "k" }] });
});

test("lists the methods of a server, or of .proto files", async () => {
  reply = { outcome: "described", services: [{ name: "acme.Users", methods: [] }] };
  const before = (await secretUses()).length;
  const { url, headers, auth } = base;
  const res = await call("post", "/grpc/describe", { url, headers, auth, protos: [], environments });
  expect(res.body).toEqual(reply);
  expect(sent[0]).toEqual({
    path: "/describe",
    body: { url: "api.x.test:443", headers: [{ key: "x-tenant", value: "in" }, { key: "Authorization", value: "Bearer s3cret" }], protos: [] },
  });
  expect(await secretUses()).toHaveLength(before + 1);

  // Nothing is sent to the server here, so its variables do not matter yet.
  await call("post", "/grpc/describe", { url: "{{nope}}", headers, auth, protos, environments }).expect(200);
  expect(sent[1]).toEqual({ path: "/describe", body: { url: "", headers: [], protos } });
  expect(await secretUses()).toHaveLength(before + 1);

  reply = { outcome: "error", code: "x", message: "bad s3cret", timeMs: 0 };
  expect((await call("post", "/grpc/describe", { url, headers, auth, protos: [], environments })).body.message).toBe("bad ••••••••");
});

test("refuses what cannot be a gRPC request", async () => {
  const { grpc, ...withoutTarget } = base;
  for (const wrong of [
    withoutTarget,
    { ...base, method: "GET" },
    { ...base, body: { type: "urlencoded", fields: [] } },
    { ...base, grpc: { ...grpc, method: "" } },
    { ...base, grpc: { ...grpc, protos: [{ name: "a.proto", content: "x".repeat(1_000_001) }] } },
  ]) {
    expect((await call("post", "/runs", { ...wrong, environments })).status).toBe(400);
  }
  expect(sent).toEqual([]);
});

test("a gRPC request is saved, versioned, forked and published like any other", async () => {
  const row = { key: "x-tenant", value: "in", enabled: true };
  const content = { ...base, params: [], headers: [row, { ...row, enabled: false }] };
  const { id } = (await call("post", "/collections", { name: "Users", teamId: null })).body;
  const saved = await call("post", `/collections/${id}/requests`, { name: "Get user", folderId: null, content, comment: "First" });
  expect(saved.status).toBe(201);
  expect(saved.body.content).toEqual(content);
  const [tree] = (await call("get", "/collections")).body;
  expect(tree.requests).toMatchObject([{ name: "Get user", method: "GRPC", version: 1 }]);

  const next = { ...content, grpc: { ...content.grpc, method: "Remove", protos: [] } };
  await call("post", `/requests/${saved.body.id}/versions`, { content: next, comment: "Other method", isBreakingChange: true }).expect(201);
  expect((await call("get", `/requests/${saved.body.id}/versions/1`)).body.content).toEqual(content);
  expect((await call("get", `/requests/${saved.body.id}/versions/2`)).body.content).toEqual(next);
  const [rows] = await pool.query<RowDataPacket[]>("SELECT protocol FROM api_definitions WHERE id = ?", [saved.body.id]);
  expect(rows[0]!.protocol).toBe("grpc");

  const fork = (await call("post", `/collections/${id}/fork`, { name: "Copy", teamId: null })).body.id;
  const copy = (await call("get", "/collections")).body.find((c: any) => c.id === fork).requests[0];
  expect((await call("get", `/requests/${copy.id}`)).body.content).toEqual(next);

  await call("put", `/collections/${id}/publication`, { description: null }).expect(204);
  expect((await call("get", `/marketplace/requests/${saved.body.id}`)).body.content).toEqual(next);
  // Postman's format has no place for it.
  expect((await call("get", `/collections/${id}/export`)).body.item).toEqual([]);
});
