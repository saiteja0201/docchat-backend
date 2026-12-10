import { withTransaction } from "../../utils/dbUtil";
import { embedTexts, toVector } from "../documents/embeddingService";

export type RetrievedChunk = {
  id: string;
  documentId: string;
  documentName: string;
  version: number;
  pageStart: number;
  pageEnd: number;
  /** False for txt/md/docx, which have no real pages. */
  paged: boolean;
  kind: "text" | "table";
  section: string | null;
  content: string;
  /** Cosine similarity (0..1) if the chunk came from vector search, else null. */
  similarity: number | null;
  /** True if the chunk matched the keyword (full-text) query. */
  keywordMatch: boolean;
  score: number;
};

const CANDIDATES = 30;
const RRF_K = 60;

const STOPWORDS = new Set(
  "a an and are as at be by for from has have how i in is it its of on or that the their there this to was were what when where which who whom why will with you your do does did can could should would about into than then them they we our us if not no any all".split(
    " ",
  ),
);

/** Build an OR-style tsquery from free text. Only [a-z0-9] tokens survive, so no operator injection. */
export function keywordQuery(question: string): string | null {
  const tokens = (question.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
    (t) => t.length >= 2 && !STOPWORDS.has(t),
  );
  const unique = [...new Set(tokens)].slice(0, 24);
  return unique.length ? unique.join(" | ") : null;
}

/**
 * Hybrid retrieval: vector similarity + keyword match, merged with Reciprocal Rank Fusion.
 *
 * PRIVACY: both queries filter on c.user_id = $1 directly (no join needed to enforce it)
 * and only on documents whose status is 'ready', so superseded versions never surface.
 */
export async function retrieve(userId: string, question: string, limit = 8): Promise<RetrievedChunk[]> {
  const [queryVec] = await embedTexts([question], "query");
  const tsq = keywordQuery(question);

  return withTransaction(async (client) => {
    // The HNSW index filters AFTER the nearest-neighbour search. Without iterative scan, a
    // user with few chunks in a busy multi-tenant table could get fewer results than exist
    // because other tenants' vectors fill the candidate list. Keep scanning until we have enough.
    await client.query("SET LOCAL hnsw.iterative_scan = 'strict_order'");
    await client.query("SET LOCAL hnsw.ef_search = 100");

    const vec = await client.query(
      `SELECT c.id, c.document_id, d.name, d.version, d.page_count IS NOT NULL AS paged, c.page_start, c.page_end, c.kind, c.section, c.content,
              1 - (c.embedding <=> $2::vector) AS similarity
       FROM chunks c JOIN documents d ON d.id = c.document_id
       WHERE c.user_id = $1 AND d.user_id = $1 AND d.status = 'ready'
       ORDER BY c.embedding <=> $2::vector
       LIMIT ${CANDIDATES}`,
      [userId, toVector(queryVec!)],
    );

    const kw = tsq
      ? await client.query(
          `SELECT c.id, c.document_id, d.name, d.version, d.page_count IS NOT NULL AS paged, c.page_start, c.page_end, c.kind, c.section, c.content
           FROM chunks c JOIN documents d ON d.id = c.document_id,
                to_tsquery('english', $2) q
           WHERE c.user_id = $1 AND d.user_id = $1 AND d.status = 'ready' AND c.tsv @@ q
           ORDER BY ts_rank_cd(c.tsv, q) DESC
           LIMIT ${CANDIDATES}`,
          [userId, tsq],
        )
      : { rows: [] as any[] };

    const merged = new Map<string, RetrievedChunk>();
    const upsert = (r: any, rank: number, from: "vec" | "kw") => {
      const existing = merged.get(r.id);
      const add = 1 / (RRF_K + rank + 1);
      if (existing) {
        existing.score += add;
        if (from === "vec") existing.similarity = Number(r.similarity);
        else existing.keywordMatch = true;
        return;
      }
      merged.set(r.id, {
        id: r.id,
        documentId: r.document_id,
        documentName: r.name,
        version: r.version,
        pageStart: r.page_start,
        pageEnd: r.page_end,
        paged: r.paged,
        kind: r.kind,
        section: r.section,
        content: r.content,
        similarity: from === "vec" ? Number(r.similarity) : null,
        keywordMatch: from === "kw",
        score: add,
      });
    };
    vec.rows.forEach((r, i) => upsert(r, i, "vec"));
    kw.rows.forEach((r, i) => upsert(r, i, "kw"));

    return [...merged.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  });
}
