import { pool } from "../../utils/dbUtil";
import type { Citation } from "../../helpers/citationVerifier";

/** All functions take userId first and filter on it: a conversation that isn't yours doesn't exist. */

export async function createConversation(userId: string, title: string) {
  const { rows } = await pool.query(
    'INSERT INTO conversations(user_id, title) VALUES ($1,$2) RETURNING id, title, created_at AS "createdAt"',
    [userId, title.slice(0, 80)],
  );
  return rows[0] as { id: string; title: string; createdAt: string };
}

export async function conversationExists(userId: string, id: string): Promise<boolean> {
  const { rows } = await pool.query("SELECT 1 FROM conversations WHERE id = $1 AND user_id = $2", [
    id,
    userId,
  ]);
  return rows.length > 0;
}

export async function listConversations(userId: string) {
  const { rows } = await pool.query(
    `SELECT id, title, created_at AS "createdAt" FROM conversations
     WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [userId],
  );
  return rows;
}

export async function deleteConversation(userId: string, id: string): Promise<boolean> {
  const res = await pool.query("DELETE FROM conversations WHERE id = $1 AND user_id = $2", [id, userId]);
  return (res.rowCount ?? 0) > 0;
}

export async function addMessage(
  userId: string,
  conversationId: string,
  role: "user" | "assistant",
  content: string,
  citations: Citation[] | null,
) {
  const { rows } = await pool.query(
    `INSERT INTO messages(conversation_id, user_id, role, content, citations)
     SELECT $2, $1, $3, $4, $5::jsonb
     WHERE EXISTS (SELECT 1 FROM conversations WHERE id = $2 AND user_id = $1)
     RETURNING id, role, content, created_at AS "createdAt"`,
    [userId, conversationId, role, content, citations ? JSON.stringify(citations) : null],
  );
  if (!rows[0]) throw new Error("conversation not found");
  return rows[0] as { id: string; role: "user" | "assistant"; content: string; createdAt: string };
}

export async function recentHistory(userId: string, conversationId: string, limit = 6) {
  const { rows } = await pool.query(
    `SELECT role, content FROM (
       SELECT role, content, created_at FROM messages
       WHERE conversation_id = $2 AND user_id = $1 ORDER BY created_at DESC LIMIT $3
     ) t ORDER BY created_at ASC`,
    [userId, conversationId, limit],
  );
  return rows as { role: "user" | "assistant"; content: string }[];
}

/** Messages with each citation flagged `stale` when its document has since been replaced by a newer version. */
export async function getMessages(userId: string, conversationId: string) {
  const { rows } = await pool.query(
    `SELECT id, role, content, citations, created_at AS "createdAt" FROM messages
     WHERE conversation_id = $2 AND user_id = $1 ORDER BY created_at ASC`,
    [userId, conversationId],
  );
  const docIds = new Set<string>();
  for (const m of rows) for (const c of m.citations ?? []) docIds.add(c.documentId);
  const stale = new Set<string>();
  if (docIds.size) {
    const d = await pool.query(
      "SELECT id FROM documents WHERE user_id = $1 AND id = ANY($2::uuid[]) AND status = 'superseded'",
      [userId, [...docIds]],
    );
    d.rows.forEach((r) => stale.add(r.id));
  }
  return rows.map((m) => ({
    ...m,
    citations: m.citations
      ? m.citations.map((c: Citation) => ({ ...c, stale: stale.has(c.documentId) }))
      : null,
  }));
}
