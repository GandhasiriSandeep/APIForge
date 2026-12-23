import mysql, { type Connection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, expect, test } from "vitest";
import { MIGRATIONS_DIR, migrate } from "../src/db/migrate.js";
import { createTestDatabase } from "./db.js";

let db: Awaited<ReturnType<typeof createTestDatabase>>;
let c: Connection;
let userId: number;
let teamId: number;

async function insert(sql: string, params: (string | number | boolean | null)[] = []) {
  const [r] = await c.execute<ResultSetHeader>(sql, params);
  return r.insertId;
}
async function count(table: string, where: string, id: number) {
  const [rows] = await c.execute<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where} = ?`, [id]);
  return rows[0]!.n as number;
}
const addCollection = () =>
  insert("INSERT INTO collections (team_id, name, created_by) VALUES (?, 'Payments', ?)", [teamId, userId]);
const addDefinition = (collectionId: number) =>
  insert("INSERT INTO api_definitions (collection_id, name, created_by) VALUES (?, 'Get order', ?)", [collectionId, userId]);
const addVersion = (definitionId: number, n: number, comment: string) =>
  insert(
    "INSERT INTO api_versions (api_definition_id, version_number, method, url, change_comment, created_by) VALUES (?, ?, 'GET', '/orders', ?, ?)",
    [definitionId, n, comment, userId],
  );

beforeAll(async () => {
  db = await createTestDatabase();
  await migrate(db.url, MIGRATIONS_DIR);
  c = await mysql.createConnection(db.url);
  userId = await insert("INSERT INTO users (sso_id, email) VALUES ('s1', 'a@example.com')");
  teamId = await insert("INSERT INTO teams (name, slug, created_by) VALUES ('Core', 'core', ?)", [userId]);
});
afterAll(async () => {
  await c.end();
  await db.drop();
});

test("foreign keys are enforced", async () => {
  await expect(insert("INSERT INTO teams (name, slug, created_by) VALUES ('X', 'x', 999999)")).rejects.toThrow(/foreign key/i);
});

test("a version needs a non-blank change comment", async () => {
  const def = await addDefinition(await addCollection());
  await expect(addVersion(def, 1, "   ")).rejects.toThrow(/check constraint/i);
  await expect(addVersion(def, 1, "First cut")).resolves.toBeGreaterThan(0);
});

test("version numbers are unique per definition", async () => {
  const def = await addDefinition(await addCollection());
  await addVersion(def, 1, "one");
  await expect(addVersion(def, 1, "again")).rejects.toThrow(/duplicate/i);
});

test("a collection belongs to exactly one of a team or a user", async () => {
  const sql = "INSERT INTO collections (team_id, owner_user_id, name, created_by) VALUES (?, ?, 'C', ?)";
  await expect(insert(sql, [null, null, userId])).rejects.toThrow(/check constraint/i);
  await expect(insert(sql, [teamId, userId, userId])).rejects.toThrow(/check constraint/i);
  await expect(insert(sql, [null, userId, userId])).resolves.toBeGreaterThan(0);
});

test("an environment's owner matches its scope", async () => {
  const sql = "INSERT INTO environments (scope, team_id, user_id, name) VALUES (?, ?, ?, 'E')";
  await expect(insert(sql, ["team", null, userId])).rejects.toThrow(/check constraint/i);
  await expect(insert(sql, ["global", teamId, null])).rejects.toThrow(/check constraint/i);
  await expect(insert(sql, ["personal", null, userId])).resolves.toBeGreaterThan(0);
  await expect(insert(sql, ["team", teamId, null])).resolves.toBeGreaterThan(0);
  await expect(insert(sql, ["global", null, null])).resolves.toBeGreaterThan(0);
});

test("a user or team gets at most one permission row per collection", async () => {
  const col = await addCollection();
  const sql = "INSERT INTO collection_permissions (collection_id, team_id, user_id, permission, granted_by) VALUES (?, ?, ?, 'viewer', ?)";
  await insert(sql, [col, null, userId, userId]);
  await insert(sql, [col, teamId, null, userId]);
  await expect(insert(sql, [col, null, userId, userId])).rejects.toThrow(/duplicate/i);
  await expect(insert(sql, [col, teamId, null, userId])).rejects.toThrow(/duplicate/i);
});

test("deleting a collection removes its contents but keeps request history", async () => {
  const col = await addCollection();
  const root = await insert("INSERT INTO folders (collection_id, name) VALUES (?, 'root')", [col]);
  await insert("INSERT INTO folders (collection_id, parent_id, name) VALUES (?, ?, 'child')", [col, root]);
  const def = await addDefinition(col);
  const version = await addVersion(def, 1, "one");
  await c.execute("UPDATE api_definitions SET current_version_id = ? WHERE id = ?", [version, def]);
  await insert("INSERT INTO version_comments (api_version_id, user_id, body) VALUES (?, ?, 'hi')", [version, userId]);
  const run = await insert(
    "INSERT INTO request_history (user_id, api_version_id, method, url) VALUES (?, ?, 'GET', 'https://x.test')",
    [userId, version],
  );

  await c.execute("DELETE FROM collections WHERE id = ?", [col]);

  expect(await count("folders", "collection_id", col)).toBe(0);
  expect(await count("api_versions", "api_definition_id", def)).toBe(0);
  expect(await count("version_comments", "api_version_id", version)).toBe(0);
  expect(await count("request_history", "id", run)).toBe(1);
});
