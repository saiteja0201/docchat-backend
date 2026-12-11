import crypto from "node:crypto";
import { config } from "../../../config/options";

/** Must match vector(1024) in the migration. */
export const EMBEDDING_DIM = 1024;
const BATCH = 64;

export type EmbedKind = "document" | "query";

export async function embedTexts(texts: string[], kind: EmbedKind): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += BATCH) {
    const batch = texts.slice(i, i + BATCH);
    out.push(...(await embedBatch(batch, kind)));
  }
  return out;
}

async function embedBatch(batch: string[], kind: EmbedKind): Promise<number[][]> {
  switch (config.EMBEDDING_PROVIDER) {
    case "openai":
      return openai(batch);
    case "voyage":
      return voyage(batch, kind);
    case "gemini":
      return gemini(batch, kind);
    case "fake":
      return batch.map(fakeEmbedding);
  }
}

async function postJson(url: string, key: string | undefined, body: unknown, name: string) {
  if (!key) throw new Error(`${name} API key is not configured`);
  // One retry on rate limit / transient server errors.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.ok) return (await res.json()) as { data: { embedding: number[]; index: number }[] };
    if (attempt === 0 && (res.status === 429 || res.status >= 500)) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    throw new Error(`${name} embeddings request failed (${res.status})`);
  }
}

async function openai(input: string[]) {
  const json = await postJson(
    "https://api.openai.com/v1/embeddings",
    config.OPENAI_API_KEY,
    { model: config.EMBEDDING_MODEL, input, dimensions: EMBEDDING_DIM },
    "OpenAI",
  );
  return ordered(json.data, input.length);
}

async function voyage(input: string[], kind: EmbedKind) {
  const json = await postJson(
    "https://api.voyageai.com/v1/embeddings",
    config.VOYAGE_API_KEY,
    {
      model: config.EMBEDDING_MODEL,
      input,
      input_type: kind,
      output_dimension: EMBEDDING_DIM,
    },
    "Voyage",
  );
  return ordered(json.data, input.length);
}

/**
 * Gemini batchEmbedContents. gemini-embedding-001 returns 3072 dims by default; we request 1024 via
 * outputDimensionality. Truncated vectors are not unit length for this model, so we L2-normalise
 * (cosine distance is scale-invariant, but normalising keeps scores comparable to other providers).
 */
async function gemini(input: string[], kind: EmbedKind) {
  const key = config.GEMINI_API_KEY;
  if (!key) throw new Error("Gemini API key is not configured");
  const model = `models/${config.GEMINI_EMBEDDING_MODEL}`;
  const body = {
    requests: input.map((text) => ({
      model,
      content: { parts: [{ text }] },
      taskType: kind === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT",
      outputDimensionality: EMBEDDING_DIM,
    })),
  };
  // Free-tier quotas are tight; back off on rate limits a few times.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/${model}:batchEmbedContents`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.ok) {
      const json = (await res.json()) as { embeddings?: { values?: number[] }[] };
      const vectors = (json.embeddings ?? []).map((e) => e.values ?? []);
      return ordered(
        vectors.map((v, index) => ({ embedding: l2normalize(v), index })),
        input.length,
      );
    }
    if (attempt < 3 && (res.status === 429 || res.status >= 500)) {
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }
    throw new Error(`Gemini embeddings request failed (${res.status})`);
  }
}

function l2normalize(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return norm > 0 ? v.map((x) => x / norm) : v;
}

function ordered(data: { embedding: number[]; index: number }[], expected: number) {
  if (data.length !== expected) throw new Error("Embedding provider returned wrong count");
  const sorted = [...data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  for (const v of sorted) {
    if (v.length !== EMBEDDING_DIM)
      throw new Error(`Embedding has ${v.length} dims, expected ${EMBEDDING_DIM}`);
  }
  return sorted;
}

/**
 * Deterministic hashed bag-of-words embedding for tests/offline dev only.
 * Texts sharing words get similar vectors, which is enough to exercise retrieval.
 */
export function fakeEmbedding(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIM).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9$%.]+/g) ?? []) {
    const h = crypto.createHash("md5").update(word).digest();
    v[h.readUInt16BE(0) % EMBEDDING_DIM]! += 1;
    v[h.readUInt16BE(2) % EMBEDDING_DIM]! += 0.5;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

/** pgvector text literal. */
export const toVector = (v: number[]) => `[${v.join(",")}]`;
