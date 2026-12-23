import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import mysql, { type RowDataPacket } from "mysql2/promise";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url));

const LOCK_TIMEOUT_SEC = 60;

/**
 * Applies the .sql files in `dir` that have not run yet, in name order, and
 * returns their names. A named MySQL lock makes it safe for several pods to
 * call this at once.
 *
 * MySQL commits each DDL statement on its own, so a file that fails halfway
 * leaves its earlier statements in place. Keep migration files small.
 */
export async function migrate(databaseUrl: string, dir: string): Promise<string[]> {
  const connection = await mysql.createConnection({ uri: databaseUrl, multipleStatements: true });
  try {
    // Lock names are server-wide, so include the database.
    const [locks] = await connection.query<RowDataPacket[]>(
      "SELECT GET_LOCK(CONCAT('migrate:', DATABASE()), ?) AS acquired",
      [LOCK_TIMEOUT_SEC],
    );
    if (locks[0]?.acquired !== 1) throw new Error("Timed out waiting for another migration run to finish");

    await connection.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       VARCHAR(255) PRIMARY KEY,
        checksum   CHAR(64) NOT NULL,
        applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
    const [rows] = await connection.query<RowDataPacket[]>("SELECT name, checksum FROM schema_migrations");
    const applied = new Map(rows.map((r) => [r.name as string, r.checksum as string]));

    const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
    const ran: string[] = [];
    for (const name of files) {
      const sql = await readFile(join(dir, name), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const previous = applied.get(name);
      if (previous === checksum) continue;
      if (previous) throw new Error(`${name} has changed since it was applied. Add a new migration instead.`);

      try {
        await connection.query(sql);
      } catch (cause) {
        throw new Error(`Migration ${name} failed: ${(cause as Error).message}`, { cause });
      }
      await connection.query("INSERT INTO schema_migrations (name, checksum) VALUES (?, ?)", [name, checksum]);
      ran.push(name);
    }
    return ran;
  } finally {
    // Closing the connection also releases the lock.
    await connection.end();
  }
}
