import { parsePdf } from "./pdf";
import { parseDocx, parseText } from "./text";
import { ParsedDocument, ParseError } from "./types";

export type FileKind = "pdf" | "docx" | "text";

export const MIME: Record<FileKind, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  text: "text/plain",
};

/**
 * Decide the file type from its CONTENT, never from the client-supplied name
 * or Content-Type. Returns null for anything unsupported.
 */
export function sniffKind(buf: Buffer, filename: string): FileKind | null {
  if (buf.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (buf.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
    return /\.docx$/i.test(filename) ? "docx" : null;
  }
  if (/\.(txt|md|markdown)$/i.test(filename) && looksLikeUtf8Text(buf)) return "text";
  return null;
}

function looksLikeUtf8Text(buf: Buffer): boolean {
  if (buf.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return true;
  } catch {
    return false;
  }
}

export async function parseFile(buf: Buffer, kind: FileKind): Promise<ParsedDocument> {
  const parsed =
    kind === "pdf"
      ? await parsePdf(buf)
      : kind === "docx"
        ? await parseDocx(buf)
        : parseText(buf.toString("utf8"));

  const chars = parsed.blocks.reduce((n, b) => n + b.text.length, 0);
  const pages = parsed.pageCount ?? 1;
  // Almost no text per page means a scanned/image-only file. Indexing nothing
  // silently would be worse than refusing, so say so.
  if (chars < 40 * pages) {
    throw new ParseError(
      kind === "pdf"
        ? "No readable text found. This looks like a scanned or image-only PDF, which isn't supported yet."
        : "This file contains no readable text.",
    );
  }
  return parsed;
}

export { ParseError };
export type { ParsedDocument };
