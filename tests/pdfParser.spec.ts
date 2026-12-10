import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { chunkBlocks } from "../src/helpers/chunker";
import { parsePdf } from "../src/helpers/parse/pdf";

async function makePdf(pages: { text: string; x: number; y: number; size?: number }[][]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const items of pages) {
    const page = doc.addPage([612, 792]);
    for (const it of items) page.drawText(it.text, { x: it.x, y: it.y, size: it.size ?? 11, font });
  }
  return Buffer.from(await doc.save());
}

test("reconstructs a table as markdown and keeps prose and headings", async () => {
  const rows = [
    ["Plan", "Price", "Seats"],
    ["Basic", "$10", "5"],
    ["Pro", "$25", "20"],
    ["Enterprise", "$99", "Unlimited"],
  ];
  const items = [
    { text: "Pricing Overview", x: 72, y: 720, size: 20 },
    { text: "Our plans are billed monthly and may change with notice.", x: 72, y: 690 },
    ...rows.flatMap((r, i) =>
      r.map((text, c) => ({ text, x: 72 + c * 150, y: 640 - i * 18 })),
    ),
    { text: "All prices exclude tax.", x: 72, y: 520 },
  ];
  const parsed = await parsePdf(await makePdf([items]));

  assert.equal(parsed.pageCount, 1);
  const types = parsed.blocks.map((b) => b.type);
  assert.deepEqual(types, ["heading", "paragraph", "table", "paragraph"]);

  const table = parsed.blocks.find((b) => b.type === "table")!.text;
  assert.match(table, /\| Plan \| Price \| Seats \|/);
  assert.match(table, /\| Pro \| \$25 \| 20 \|/);
  assert.match(table, /\| Enterprise \| \$99 \| Unlimited \|/);
});

test("tracks page numbers across pages", async () => {
  const buf = await makePdf([
    [{ text: "First page has enough words to count as real text content here.", x: 72, y: 700 }],
    [{ text: "Second page content lives on page two of this test document.", x: 72, y: 700 }],
  ]);
  const parsed = await parsePdf(buf);
  assert.equal(parsed.pageCount, 2);
  const chunks = chunkBlocks(parsed.blocks);
  assert.equal(chunks[0]!.pageStart, 1);
  assert.equal(chunks[chunks.length - 1]!.pageEnd, 2);
});

test("rejects garbage that is not a PDF", async () => {
  await assert.rejects(parsePdf(Buffer.from("%PDF-1.4 not really a pdf")), /could not be read/);
});
