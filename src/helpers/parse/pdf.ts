import { MAX_PDF_PAGES } from "../../constants/limits";
import { Block, ParsedDocument, ParseError } from "./types";

type Item = { str: string; x: number; y: number; w: number; h: number };
type Cell = { x: number; text: string };
type Line = { y: number; h: number; cells: Cell[] };

/**
 * Parse a PDF into ordered blocks (headings, paragraphs, tables) with page numbers.
 * Text-based PDFs only: scanned PDFs yield no text and are rejected by the caller.
 */
export async function parsePdf(buffer: Buffer): Promise<ParsedDocument> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: false,
    verbosity: 0,
  });
  let pdf;
  try {
    pdf = await task.promise;
  } catch {
    await task.destroy().catch(() => {});
    throw new ParseError("This PDF could not be read (corrupt or password-protected).");
  }
  if (pdf.numPages > MAX_PDF_PAGES) {
    await task.destroy().catch(() => {});
    throw new ParseError(`PDF has ${pdf.numPages} pages; the limit is ${MAX_PDF_PAGES}.`);
  }

  const blocks: Block[] = [];
  try {
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const it of content.items) {
        if (!("str" in it) || !it.str.trim()) continue;
        items.push({
          str: it.str,
          x: it.transform[4],
          y: it.transform[5],
          w: it.width,
          h: it.height || Math.abs(it.transform[3]) || 10,
        });
      }
      blocks.push(...pageToBlocks(items, p));
      page.cleanup();
    }
  } finally {
    await task.destroy().catch(() => {});
  }
  return { pageCount: pdf.numPages, blocks };
}

/** Exported for unit tests: turn positioned text items on one page into blocks. */
export function pageToBlocks(items: Item[], page: number): Block[] {
  const lines = buildLines(items);
  if (lines.length === 0) return [];

  const bodyH = median(lines.map((l) => l.h));
  const blocks: Block[] = [];
  let para: string[] = [];
  let lastY: number | null = null;
  const flushPara = () => {
    if (para.length) blocks.push({ type: "paragraph", text: para.join(" "), page });
    para = [];
  };

  let i = 0;
  while (i < lines.length) {
    const run = tableRunAt(lines, i);
    if (run > 0) {
      flushPara();
      blocks.push({ type: "table", text: renderTable(lines.slice(i, i + run)), page });
      lastY = lines[i + run - 1]!.y;
      i += run;
      continue;
    }
    const line = lines[i]!;
    const text = line.cells.map((c) => c.text).join(" ");
    const isHeading = line.h > bodyH * 1.15 && text.length < 120;
    const bigGap = lastY !== null && lastY - line.y > line.h * 1.8;
    if (isHeading) {
      flushPara();
      blocks.push({ type: "heading", text, page });
    } else {
      if (bigGap) flushPara();
      para.push(text);
    }
    lastY = line.y;
    i++;
  }
  flushPara();
  return blocks;
}

function buildLines(items: Item[]): Line[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Item[][] = [];
  for (const it of sorted) {
    const row = rows[rows.length - 1];
    if (row && Math.abs(row[0]!.y - it.y) <= Math.max(2, it.h * 0.4)) row.push(it);
    else rows.push([it]);
  }
  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const h = Math.max(...row.map((r) => r.h));
    const gapThreshold = Math.max(8, h * 0.9);
    const cells: Cell[] = [];
    let prevEnd = -Infinity;
    for (const it of row) {
      const gap = it.x - prevEnd;
      const last = cells[cells.length - 1];
      if (last && gap <= gapThreshold) {
        last.text += (gap > h * 0.15 ? " " : "") + it.str;
      } else {
        cells.push({ x: it.x, text: it.str });
      }
      prevEnd = it.x + it.w;
    }
    for (const c of cells) c.text = c.text.replace(/\s+/g, " ").trim();
    return { y: row[0]!.y, h, cells: cells.filter((c) => c.text) };
  });
}

const X_TOL = 12;

/** Length of the table starting at lines[i], or 0 if none starts there. */
function tableRunAt(lines: Line[], i: number): number {
  let n = 0;
  while (i + n < lines.length && lines[i + n]!.cells.length >= 2) n++;
  if (n < 2) return 0;
  const run = lines.slice(i, i + n);
  const anchors = columnAnchors(run);
  // Real tables have a stable set of columns; ragged two-column prose does not.
  return anchors.length >= 2 && anchors.length <= 14 ? n : 0;
}

function columnAnchors(rows: Line[]): number[] {
  const xs = rows.flatMap((r) => r.cells.map((c) => c.x)).sort((a, b) => a - b);
  const anchors: number[] = [];
  for (const x of xs) {
    const last = anchors[anchors.length - 1];
    if (last === undefined || x - last > X_TOL) anchors.push(x);
  }
  return anchors;
}

function renderTable(rows: Line[]): string {
  const anchors = columnAnchors(rows);
  const grid = rows.map((r) => {
    const out: string[] = anchors.map(() => "");
    for (const c of r.cells) {
      let best = 0;
      for (let k = 0; k < anchors.length; k++) {
        if (Math.abs(anchors[k]! - c.x) < Math.abs(anchors[best]! - c.x)) best = k;
      }
      out[best] = out[best] ? `${out[best]} ${c.text}` : c.text;
    }
    return out.map((s) => s.replace(/\|/g, "\\|"));
  });
  const header = grid[0]!;
  const md = [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...grid.slice(1).map((r) => `| ${r.join(" | ")} |`),
  ];
  return md.join("\n");
}

function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 10;
}
