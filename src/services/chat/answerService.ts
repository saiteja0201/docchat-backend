import crypto from "node:crypto";
import { config } from "../../../config/options";
import { pool } from "../../utils/dbUtil";
import { Citation, verify } from "../../helpers/citationVerifier";
import { buildPrompt, buildSystemPrompt } from "../../helpers/promptBuilder";
import { Llm, RawAnswer } from "./llmService";
import { retrieve, RetrievedChunk } from "./retrievalService";

export type AnswerResult =
  | { refused: false; answer: string; citations: Citation[] }
  | { refused: true; reason: RefusalReason; message: string };

export type RefusalReason = "no_documents" | "not_found" | "unverifiable" | "unavailable";

const REFUSALS: Record<RefusalReason, string> = {
  no_documents: "You haven't uploaded any ready documents yet. Upload one and ask again.",
  not_found: "I couldn't find this in your documents.",
  unverifiable:
    "I found related passages but couldn't produce an answer I could fully back with exact quotes from your documents, so I'd rather not guess.",
  unavailable: "The answering service is unavailable right now. Please try again in a moment.",
};

const refuse = (reason: RefusalReason): AnswerResult => ({
  refused: true,
  reason,
  message: REFUSALS[reason],
});

/** True if retrieval found anything plausibly related. Deliberately coarse: verification is the real guard. */
function relevant(chunks: RetrievedChunk[]): boolean {
  return chunks.some((c) => c.keywordMatch || (c.similarity ?? 0) >= config.RETRIEVAL_MIN_SIM);
}

export async function answerQuestion(
  llm: Llm,
  userId: string,
  question: string,
  history: { role: "user" | "assistant"; content: string }[] = [],
): Promise<AnswerResult> {
  let standalone = question;
  if (history.length > 0) {
    try {
      standalone = await llm.condense(history, question);
    } catch {
      standalone = question; // retrieval just works a bit worse; never fail the request for this
    }
  }

  const chunks = await retrieve(userId, standalone);
  if (chunks.length === 0) {
    const has = await hasReadyDocuments(userId);
    return refuse(has ? "not_found" : "no_documents");
  }
  // Gate: nothing even loosely related → refuse without spending a model call.
  if (!relevant(chunks)) return refuse("not_found");

  // Fresh unguessable delimiter per request: a document can't forge a closing tag.
  const nonce = crypto.randomBytes(6).toString("hex");
  const system = buildSystemPrompt(nonce);
  const prompt = buildPrompt(
    standalone === question ? question : `${question}\n(Interpreted as: ${standalone})`,
    chunks,
    nonce,
  );

  let feedback: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    let raw: RawAnswer;
    try {
      raw = await llm.answer({ system, prompt, feedback });
    } catch (err) {
      console.error("llm error", err instanceof Error ? err.message : err);
      return refuse("unavailable");
    }
    if (!raw.answerable) return refuse("not_found");

    const result = verify(raw, chunks);
    if (result.ok) return { refused: false, answer: result.answer, citations: result.citations };

    feedback =
      "Your submission failed verification:\n- " +
      result.problems.join("\n- ") +
      "\nResubmit. Quotes must be copied exactly from the sources. If you cannot support the answer with exact quotes, set answerable=false.";
  }
  return refuse("unverifiable");
}

async function hasReadyDocuments(userId: string): Promise<boolean> {
  const { rows } = await pool.query(
    "SELECT 1 FROM documents WHERE user_id = $1 AND status = 'ready' LIMIT 1",
    [userId],
  );
  return rows.length > 0;
}
