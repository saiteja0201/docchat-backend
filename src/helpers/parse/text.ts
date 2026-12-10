import mammoth from "mammoth";
import { Block, ParsedDocument, ParseError } from "./types";

/** Plain text / markdown: headings, markdown tables and paragraphs. No page numbers. */
export function parseText(text: string): ParsedDocument {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  let table: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push({ type: "paragraph", text: para.join(" ").trim(), page: 1 });
    para = [];
  };
  const flushTable = () => {
    if (table.length) blocks.push({ type: "table", text: table.join("\n"), page: 1 });
    table = [];
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flushPara();
      table.push(line.trim());
      continue;
    }
    flushTable();
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      flushPara();
      blocks.push({ type: "heading", text: h[1]!.trim(), page: 1 });
    } else if (!line.trim()) {
      flushPara();
    } else {
      para.push(line.trim());
    }
  }
  flushPara();
  flushTable();
  return { pageCount: null, blocks };
}

export async function parseDocx(buffer: Buffer): Promise<ParsedDocument> {
  try {
    const { value } = await mammoth.extractRawText({ buffer });
    return parseText(value);
  } catch {
    throw new ParseError("This Word document could not be read.");
  }
}
