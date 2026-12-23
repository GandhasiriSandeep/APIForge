import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import mysql from "mysql2/promise";
import { afterEach, beforeEach, expect, test } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { createTestDatabase } from "./db.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let dir: string;

beforeEach(async () => {
  db = await createTestDatabase();
  dir = await mkdtemp(join(tmpdir(), "migrations-"));
});
afterEach(() => db.drop());

async function tables() {
  const c = await mysql.createConnection(db.url);
  const [rows] = await c.query<mysql.RowDataPacket[]>("SHOW TABLES");
  await c.end();
  return rows.map((r) => Object.values(r)[0]);
}

test("applies pending files in name order and only once", async () => {
  await writeFile(join(dir, "0002_b.sql"), "ALTER TABLE a ADD COLUMN y INT;");
  await writeFile(join(dir, "0001_a.sql"), "CREATE TABLE a (x INT); CREATE TABLE b (x INT);");

  expect(await migrate(db.url, dir)).toEqual(["0001_a.sql", "0002_b.sql"]);
  expect(await migrate(db.url, dir)).toEqual([]);
  expect(await tables()).toEqual(["a", "b", "schema_migrations"]);
});

test("refuses to run when an applied file was edited afterwards", async () => {
  await writeFile(join(dir, "0001_a.sql"), "CREATE TABLE a (x INT);");
  await migrate(db.url, dir);
  await writeFile(join(dir, "0001_a.sql"), "CREATE TABLE a (x BIGINT);");

  await expect(migrate(db.url, dir)).rejects.toThrow(/0001_a.sql.*changed/);
});

test("does not record a file that failed", async () => {
  await writeFile(join(dir, "0001_a.sql"), "CREATE TABLE a (x NOTATYPE);");
  await expect(migrate(db.url, dir)).rejects.toThrow(/0001_a.sql/);

  await writeFile(join(dir, "0001_a.sql"), "CREATE TABLE a (x INT);");
  expect(await migrate(db.url, dir)).toEqual(["0001_a.sql"]);
});

test("concurrent runs apply each file once", async () => {
  await writeFile(join(dir, "0001_a.sql"), "CREATE TABLE a (x INT);");
  const results = await Promise.all([migrate(db.url, dir), migrate(db.url, dir), migrate(db.url, dir)]);
  expect(results.flat()).toEqual(["0001_a.sql"]);
});
