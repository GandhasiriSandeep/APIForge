import { MIGRATIONS_DIR, migrate } from "./migrate.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");

const applied = await migrate(url, MIGRATIONS_DIR);
console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date");
