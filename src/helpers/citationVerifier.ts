import type { RawAnswer } from "../services/chat/llmService";
import type { RetrievedChunk } from "../services/chat/retrievalService";

export type Citation = {
  n: number;
  documentId: string;
  documentName: string;
  version: number;
  pageStart: number;
  pageEnd: number;
  /** False for txt/md/docx: the UI hides page numbers. */
  paged: boolean;
  section: string | null;
  /** The verified verbatim excerpt. */
  quote: string;
  /** Full text of the cited chunk, so the user can read the quote in context. */
  passage: string;
};

/** Lowercase and collapse everything that isn't a letter/digit, so table pipes and spacing don't matter. */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

type Verified = { ok: true; answer: string; citations: Citation[] } | { ok: false; problems: string[] };

/**
 * The server never trusts the model's citations. A citation passes only if:
 *  - it names a source that was actually retrieved for THIS user, and
 *  - its quote appears (after normalisation) inside that source's text.
 * Every inline [n] marker must point at a verified citation, and an answer with no
 * citations is not acceptable.
 */
export function verify(raw: RawAnswer, chunks: RetrievedChunk[]): Verified {
  const problems: string[] = [];
  if (raw.citations.length === 0) problems.push("The answer has no citations.");

  const citations: Citation[] = [];
  raw.citations.forEach((c, idx) => {
    const m = /^S(\d+)$/.exec(c.source.trim());
    const chunk = m ? chunks[Number(m[1]) - 1] : undefined;
    const quote = normalize(c.quote);
    if (!chunk) {
      problems.push(`Citation ${idx + 1} refers to unknown source "${c.source}".`);
    } else if (quote.length < 6) {
      problems.push(`Citation ${idx + 1} has a quote that is too short to verify.`);
    } else if (!normalize(chunk.content).includes(quote)) {
      problems.push(
        `Citation ${idx + 1}: the quote "${c.quote.slice(0, 80)}" does not appear verbatim in source ${c.source}.`,
      );
    } else {
      citations.push({
        n: idx + 1,
        documentId: chunk.documentId,
        documentName: chunk.documentName,
        version: chunk.version,
        pageStart: chunk.pageStart,
        pageEnd: chunk.pageEnd,
        paged: chunk.paged,
        section: chunk.section,
        quote: c.quote.trim(),
        passage: chunk.content,
      });
    }
  });

  const markers = [...raw.answer.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1]));
  if (markers.length === 0) problems.push("The answer text has no [n] citation markers.");
  for (const n of new Set(markers)) {
    if (!citations.some((c) => c.n === n)) problems.push(`Marker [${n}] has no verified citation.`);
  }
  if (!raw.answer.trim()) problems.push("The answer is empty.");

  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, answer: raw.answer.trim(), citations };
}
