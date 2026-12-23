import { randomBytes } from "node:crypto";
import mysql from "mysql2/promise";

const BASE_URL = process.env.TEST_DATABASE_URL ?? "mysql://root:root@127.0.0.1:3306/?allowPublicKeyRetrieval=true";

/** Creates an empty, uniquely named database so test files never share state. */
export async function createTestDatabase() {
  const name = `apiforge_test_${randomBytes(6).toString("hex")}`;
  const admin = await mysql.createConnection(BASE_URL);
  await admin.query(`CREATE DATABASE \`${name}\``);
  const url = new URL(BASE_URL);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    async drop() {
      await admin.query(`DROP DATABASE \`${name}\``);
      await admin.end();
    },
  };
}
