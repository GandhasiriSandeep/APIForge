import { pino } from "pino";
import request from "supertest";
import { expect, test } from "vitest";
import { createApp } from "../src/app.js";
import type { ExecuteRequest } from "../src/execute.js";

const seen: ExecuteRequest[] = [];
const app = createApp({
  logger: pino({ level: "silent" }),
  execute: async (r) => {
    seen.push(r);
    return { outcome: "error", code: "timeout", message: "too slow", timeMs: 5 };
  },
});

test("a failed target is still a successful run", async () => {
  const body = { method: "GET", url: "http://x.test", headers: [{ key: "A", value: "b" }] };
  const res = await request(app).post("/execute").send(body);
  expect(res.status).toBe(200);
  expect(res.body).toMatchObject({ outcome: "error", code: "timeout" });
  expect(seen).toEqual([body]);
});

test("rejects a malformed instruction", async () => {
  const res = await request(app).post("/execute").send({ method: "get it", url: "x", headers: [] });
  expect(res.status).toBe(400);
  expect(res.body.error.code).toBe("invalid_request");
  expect((await request(app).post("/execute").type("json").send("{oops")).status).toBe(400);
});

test("answers health checks", async () => {
  expect((await request(app).get("/health")).status).toBe(200);
});
