import type { Block } from "./parse/types";

export type Chunk = {
  ordinal: number;
  pageStart: number;
  pageEnd: number;
  kind: "text" | "table";
  section: string | null;
  content: string;
};

const MAX_CHARS = 2000; // ~500 tokens
const MAX_TABLE_CHARS = 5000;
const OVERLAP_CHARS = 300;

/**
 * Split parsed blocks into retrievable chunks:
 *  - never crosses a heading boundary
 *  - a table stays in one chunk; oversized tables split by rows with the header repeated
 *  - every chunk carries its page range and nearest heading
 */
export function chunkBlocks(blocks: Block[]): Chunk[] {
  const out: Omit<Chunk, "ordinal">[] = [];
  let section: string | null = null;
  let buf: { text: string; page: number }[] = [];
  let fresh = 0; // paragraphs added since the last flush (excludes the overlap seed)

  const size = () => buf.reduce((n, b) => n + b.text.length + 2, 0);

  /** Emit the buffer. `keepOverlap` seeds the next chunk with the last short paragraph. */
  const flush = (keepOverlap: boolean) => {
    if (fresh > 0) {
      out.push({
        kind: "text",
        section,
        pageStart: buf[0]!.page,
        pageEnd: buf[buf.length - 1]!.page,
        content: buf.map((b) => b.text).join("\n\n"),
      });
    }
    const tail = buf[buf.length - 1];
    buf = keepOverlap && fresh > 0 && tail && tail.text.length <= OVERLAP_CHARS ? [tail] : [];
    fresh = 0;
  };

  for (const block of blocks) {
    if (block.type === "heading") {
      flush(false);
      section = block.text;
    } else if (block.type === "table") {
      flush(false);
      for (const piece of splitTable(block.text)) {
        out.push({ kind: "table", section, pageStart: block.page, pageEnd: block.page, content: piece });
      }
    } else {
      for (const piece of splitLong(block.text)) {
        if (buf.length > 0 && size() + piece.length > MAX_CHARS) flush(true);
        buf.push({ text: piece, page: block.page });
        fresh++;
      }
    }
  }
  flush(false);

  return out.map((c, i) => ({ ...c, ordinal: i }));
}

/** Split a very long paragraph on sentence boundaries, hard-splitting as a last resort. */
function splitLong(text: string): string[] {
  if (text.length <= MAX_CHARS) return [text];
  const pieces: string[] = [];
  let cur = "";
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (sentence.length > MAX_CHARS) {
      if (cur) pieces.push(cur);
      cur = "";
      for (let i = 0; i < sentence.length; i += MAX_CHARS) pieces.push(sentence.slice(i, i + MAX_CHARS));
      continue;
    }
    if (cur && cur.length + sentence.length + 1 > MAX_CHARS) {
      pieces.push(cur);
      cur = sentence;
    } else {
      cur = cur ? `${cur} ${sentence}` : sentence;
    }
  }
  if (cur) pieces.push(cur);
  return pieces;
}

function splitTable(md: string): string[] {
  if (md.length <= MAX_TABLE_CHARS) return [md];
  const lines = md.split("\n");
  const header = lines.slice(0, 2).join("\n");
  const pieces: string[] = [];
  let cur: string[] = [];
  let len = header.length;
  for (const row of lines.slice(2)) {
    if (len + row.length + 1 > MAX_TABLE_CHARS && cur.length) {
      pieces.push(`${header}\n${cur.join("\n")}`);
      cur = [];
      len = header.length;
    }
    cur.push(row.length > MAX_TABLE_CHARS ? row.slice(0, MAX_TABLE_CHARS) : row);
    len += row.length + 1;
  }
  if (cur.length) pieces.push(`${header}\n${cur.join("\n")}`);
  return pieces;
}
