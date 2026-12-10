import fs from "node:fs/promises";
import { pool, withTransaction } from "../db/pool";
import { chunkBlocks } from "./chunk";
import { embedTexts, toVector } from "./embeddings";
import { FileKind, parseFile, ParseError } from "./parse";

export type IngestJob = {
  documentId: string;
  userId: string;
  name: string;
  kind: FileKind;
  storagePath: string;
};

const MAX_CHUNKS = 4000;

// Simple in-process queue so a burst of uploads can't exhaust memory or API rate limits.
const CONCURRENCY = 2;
let running = 0;
const queue: IngestJob[] = [];

export function enqueueIngest(job: IngestJob) {
  queue.push(job);
  pump();
}

function pump() {
  while (running < CONCURRENCY && queue.length) {
    const job = queue.shift()!;
    running++;
    ingest(job)
      .catch((err) => console.error("ingest crashed", err))
      .finally(() => {
        running--;
        pump();
      });
  }
}

/** Anything still 'processing' at boot was interrupted by a restart. */
export async function failInterruptedJobs() {
  await pool.query(
    `UPDATE documents SET status = 'failed',
       error = 'Processing was interrupted. Please upload the file again.'
     WHERE status = 'processing'`,
  );
}

async function ingest(job: IngestJob): Promise<void> {
  try {
    const buf = await fs.readFile(job.storagePath);
    const parsed = await parseFile(buf, job.kind);
    const chunks = chunkBlocks(parsed.blocks);
    if (chunks.length === 0) throw new ParseError("No text could be extracted from this file.");
    if (chunks.length > MAX_CHUNKS) {
      throw new ParseError("This document is too large to index (limit reached).");
    }

    // Context prefix helps retrieval: the embedding "knows" which document/section it is in.
    const embedInputs = chunks.map(
      (c) => `${job.name}${c.section ? ` — ${c.section}` : ""}\n${c.content}`,
    );
    const vectors = await embedTexts(embedInputs, "document");

    const staleFiles = await withTransaction(async (client) => {
      // Is this upload replacing an earlier version? (set at upload time)
      const { rows } = await client.query(
        "SELECT supersedes_id FROM documents WHERE id = $1 AND user_id = $2 AND status = 'processing'",
        [job.documentId, job.userId],
      );
      if (rows.length === 0) throw new Error("Document no longer exists"); // deleted mid-processing
      const supersedesId: string | null = rows[0].supersedes_id;

      let stale: string[] = [];
      if (supersedesId) {
        // Activate the new version and retire the old one atomically: there is no
        // moment at which both (or neither) are searchable.
        const old = await client.query(
          `UPDATE documents SET status = 'superseded'
           WHERE id = $1 AND user_id = $2 AND status = 'ready' RETURNING storage_path`,
          [supersedesId, job.userId],
        );
        if (old.rowCount === 0) {
          throw new ParseError("The document being replaced was changed or deleted. Please try again.");
        }
        await client.query("DELETE FROM chunks WHERE document_id = $1 AND user_id = $2", [
          supersedesId,
          job.userId,
        ]);
        stale = old.rows.map((r) => r.storage_path);
      }

      await client.query(
        `INSERT INTO chunks (document_id, user_id, ordinal, page_start, page_end, kind, section, content, embedding)
         SELECT $1, $2, t.ordinal, t.page_start, t.page_end, t.kind, t.section, t.content, t.embedding::vector
         FROM unnest($3::int[], $4::int[], $5::int[], $6::text[], $7::text[], $8::text[], $9::text[])
           AS t(ordinal, page_start, page_end, kind, section, content, embedding)`,
        [
          job.documentId,
          job.userId,
          chunks.map((c) => c.ordinal),
          chunks.map((c) => c.pageStart),
          chunks.map((c) => c.pageEnd),
          chunks.map((c) => c.kind),
          chunks.map((c) => c.section),
          chunks.map((c) => c.content),
          vectors.map(toVector),
        ],
      );
      await client.query(
        "UPDATE documents SET status = 'ready', error = NULL, page_count = $3 WHERE id = $1 AND user_id = $2",
        [job.documentId, job.userId, parsed.pageCount],
      );
      return stale;
    });

    // The superseded version's original file is no longer needed; remove it.
    await Promise.all(staleFiles.map((p) => fs.rm(p, { force: true })));
  } catch (err) {
    const message =
      err instanceof ParseError
        ? err.message
        : "Processing failed. Please try again later.";
    if (!(err instanceof ParseError)) console.error("ingest failed", job.documentId, err);
    await pool
      .query(
        "UPDATE documents SET status = 'failed', error = $3 WHERE id = $1 AND user_id = $2 AND status = 'processing'",
        [job.documentId, job.userId, message],
      )
      .catch(() => {});
  }
}
