import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../../../config/options";
import { MAX_DOCS_PER_USER } from "../../constants/limits";
import { pool, withTransaction } from "../../utils/dbUtil";
import { FileKind, MIME } from "../../helpers/parse";

/**
 * Every function here takes userId as a REQUIRED first argument and puts it in
 * the WHERE clause. There is intentionally no "get document by id" helper
 * without an owner: a document that isn't yours is indistinguishable from one
 * that doesn't exist.
 */

export async function listDocuments(userId: string) {
  const { rows } = await pool.query(
    `SELECT id, name, version, status, error, page_count AS "pageCount",
            size_bytes::int AS "sizeBytes", created_at AS "createdAt"
     FROM documents WHERE user_id = $1 AND status <> 'superseded'
     ORDER BY created_at DESC`,
    [userId],
  );
  return rows;
}

/**
 * Hard delete: the document row, its chunks + embeddings (ON DELETE CASCADE),
 * chat answers that cited it, and the original file on disk.
 * Returns false if the document doesn't exist for this user.
 */
export async function deleteDocument(userId: string, documentId: string): Promise<boolean> {
  const storagePaths = await withTransaction(async (client) => {
    // Include earlier versions this document retired (status 'superseded'): deleting
    // a document deletes its version history. A live document is never pulled in,
    // so deleting a failed replacement can't take the current version with it.
    const { rows } = await client.query(
      `WITH RECURSIVE chain AS (
         SELECT id, supersedes_id, storage_path FROM documents WHERE id = $1 AND user_id = $2
         UNION
         SELECT d.id, d.supersedes_id, d.storage_path
         FROM documents d JOIN chain c ON d.id = c.supersedes_id
         WHERE d.user_id = $2 AND d.status = 'superseded'
       ) SELECT id, storage_path FROM chain`,
      [documentId, userId],
    );
    if (rows.length === 0) return null;
    const ids = rows.map((r) => r.id as string);

    // Answers derived from these documents are derived data too: delete them, not just their
    // citation links, so no paraphrase of a deleted document survives in chat history.
    await client.query(
      `DELETE FROM messages
       WHERE user_id = $1 AND role = 'assistant' AND citations IS NOT NULL
         AND EXISTS (SELECT 1 FROM jsonb_array_elements(citations) c
                     WHERE (c->>'documentId')::uuid = ANY($2::uuid[]))`,
      [userId, ids],
    );
    await client.query("DELETE FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[])", [userId, ids]);
    return rows.map((r) => r.storage_path as string);
  });

  if (!storagePaths) return false;
  await Promise.all(storagePaths.map((p) => fs.rm(p, { force: true })));
  return true;
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

export class UploadError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** Strip any path, control chars and absurd length from a client-supplied filename. */
export function cleanFilename(raw: string): string {
  const base = raw.replace(/\\/g, "/").split("/").pop() ?? "";
  // Matching control characters is the whole point of this regex.
  // eslint-disable-next-line no-control-regex
  const withoutControls = base.replace(/[\u0000-\u001f\u007f]/g, "");
  const name = withoutControls.trim().slice(0, 200);
  return name || "untitled";
}

/**
 * Validate and register an upload, store the original, and return the new
 * (still 'processing') document. Indexing happens afterwards, asynchronously.
 *
 * Versioning is explicit: if a ready document with the same name exists and the
 * caller didn't say "replace it", we refuse with a name_conflict so the UI can ask.
 */
export async function createDocument(
  userId: string,
  input: { name: string; kind: FileKind; buffer: Buffer; replaceId?: string },
) {
  const contentHash = crypto.createHash("sha256").update(input.buffer).digest("hex");

  const { rows: dupes } = await pool.query(
    "SELECT id, name FROM documents WHERE user_id = $1 AND status = 'ready' AND content_hash = $2",
    [userId, contentHash],
  );
  if (dupes[0]) {
    throw new UploadError(409, `This exact file is already uploaded as "${dupes[0].name}".`, {
      code: "duplicate",
    });
  }

  const { rows: count } = await pool.query(
    "SELECT count(*)::int AS n FROM documents WHERE user_id = $1 AND status <> 'superseded'",
    [userId],
  );
  if (count[0].n >= MAX_DOCS_PER_USER) {
    throw new UploadError(400, `Document limit reached (${MAX_DOCS_PER_USER}). Delete some first.`);
  }

  let version = 1;
  let supersedesId: string | null = null;
  if (input.replaceId) {
    const { rows } = await pool.query(
      "SELECT id, version FROM documents WHERE id = $1 AND user_id = $2 AND status = 'ready'",
      [input.replaceId, userId],
    );
    if (!rows[0]) throw new UploadError(404, "The document to replace was not found.");
    version = rows[0].version + 1;
    supersedesId = rows[0].id;
  } else {
    const { rows } = await pool.query(
      "SELECT id, name, version FROM documents WHERE user_id = $1 AND status = 'ready' AND lower(name) = lower($2)",
      [userId, input.name],
    );
    if (rows[0]) {
      throw new UploadError(409, `"${rows[0].name}" already exists.`, {
        code: "name_conflict",
        existing: { id: rows[0].id, name: rows[0].name, version: rows[0].version },
      });
    }
  }

  // Path is derived from IDs only; the client's filename never touches the filesystem.
  const id = crypto.randomUUID();
  const dir = path.join(config.UPLOAD_DIR, userId);
  await fs.mkdir(dir, { recursive: true });
  const storagePath = path.resolve(dir, id);
  await fs.writeFile(storagePath, input.buffer, { mode: 0o600 });

  try {
    const { rows } = await pool.query(
      `INSERT INTO documents (id, user_id, name, version, supersedes_id, status, content_hash, mime_type, size_bytes, storage_path)
       VALUES ($1,$2,$3,$4,$5,'processing',$6,$7,$8,$9)
       RETURNING id, name, version, status, size_bytes::int AS "sizeBytes", created_at AS "createdAt"`,
      [
        id,
        userId,
        input.name,
        version,
        supersedesId,
        contentHash,
        MIME[input.kind],
        input.buffer.length,
        storagePath,
      ],
    );
    return { document: rows[0], storagePath };
  } catch (err) {
    await fs.rm(storagePath, { force: true });
    throw err;
  }
}
