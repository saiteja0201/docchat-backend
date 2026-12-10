import { Pool, PoolClient } from "pg";
import { config } from "../../config/options";

export const pool = new Pool({ connectionString: config.DATABASE_URL });

/** Run fn inside a transaction; rolls back on any error. */
export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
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
