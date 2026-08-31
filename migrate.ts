/**
 * Applies every SQL file in ./migrations in name order, once.
 * Usage: DATABASE_URL=postgres://... node --experimental-strip-types scripts/migrate.ts
 */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getPool, query } from "../lib/db.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

await query(`CREATE TABLE IF NOT EXISTS schema_migrations (
  name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);

const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
for (const f of files) {
  const done = await query(`SELECT 1 FROM schema_migrations WHERE name = $1`, [f]);
  if (done.length) {
    console.log(`skip   ${f}`);
    continue;
  }
  const sql = await readFile(join(dir, f), "utf8");
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query(sql);
    await client.query(`INSERT INTO schema_migrations (name) VALUES ($1)`, [f]);
    await client.query("COMMIT");
    console.log(`apply  ${f}`);
  } catch (e) {
    await client.query("ROLLBACK");
    console.error(`FAILED ${f}: ${(e as Error).message}`);
    process.exit(1);
  } finally {
    client.release();
  }
}
await getPool().end();
console.log("migrations up to date");
