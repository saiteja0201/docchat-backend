import fs from "node:fs";
import path from "node:path";
import { config } from "../../config/options";
import { pool } from "./dbUtil";

/** Minimal forward-only migration runner: applies *.sql files in name order, once each. */
export async function migrate(): Promise<void> {
  const dir = [
    path.resolve(__dirname, "../../migrations"),
    path.resolve(__dirname, "../../../migrations"),
  ].find((d) => fs.existsSync(d));
  if (!dir) throw new Error("migrations directory not found");
  const client = await pool.connect();
  try {
    // Advisory lock so concurrent starts don't race.
    await client.query("SELECT pg_advisory_lock(727274)");
    // DB_SCHEMA is validated as a plain identifier in config, so quoting it here is safe.
    if (config.DB_SCHEMA) await client.query(`CREATE SCHEMA IF NOT EXISTS "${config.DB_SCHEMA}"`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    const done = new Set(
      (await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name as string),
    );
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`migration applied: ${file}`);
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(727274)").catch(() => {});
    client.release();
  }
}
