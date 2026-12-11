import { Pool, PoolClient } from "pg";
import { config } from "../../config/options";

export const pool = new Pool({
  ...(config.DATABASE_URL
    ? { connectionString: config.DATABASE_URL }
    : {
        host: config.DB_HOST,
        port: config.DB_PORT,
        database: config.DB_NAME,
        user: config.DB_USER,
        password: config.DB_PASSWORD,
      }),
  min: config.DB_MIN_CLIENTS,
  max: config.DB_MAX_CLIENTS,
  // Keep this app's tables in its own schema; public stays on the path for the pgvector extension.
  ...(config.DB_SCHEMA ? { options: `-c search_path=${config.DB_SCHEMA},public` } : {}),
});

/** Run fn inside a transaction; rolls back on any error. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
