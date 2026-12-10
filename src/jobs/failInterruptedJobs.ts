import { pool } from "../utils/dbUtil";

/** Anything still 'processing' at boot was interrupted by a restart. */
export async function failInterruptedJobs() {
  await pool.query(
    `UPDATE documents SET status = 'failed',
       error = 'Processing was interrupted. Please upload the file again.'
     WHERE status = 'processing'`,
  );
}
