import assert from "node:assert/strict";
import { test } from "node:test";
import { chunkBlocks } from "../src/helpers/chunker";
import type { Block } from "../src/helpers/parse/types";

const para = (text: string, page = 1): Block => ({ type: "paragraph", text, page });

test("never merges across headings and records the section", () => {
  const chunks = chunkBlocks([
    { type: "heading", text: "Termination", page: 1 },
    para("Either party may terminate with 30 days notice."),
    { type: "heading", text: "Payment", page: 2 },
    para("Invoices are due within 45 days.", 2),
  ]);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0]!.section, "Termination");
  assert.equal(chunks[1]!.section, "Payment");
  assert.equal(chunks[1]!.pageStart, 2);
  assert.ok(!chunks[0]!.content.includes("Invoices"));
});

test("keeps a table in a single chunk", () => {
  const table = "| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |";
  const chunks = chunkBlocks([para("Intro."), { type: "table", text: table, page: 3 }]);
  const t = chunks.filter((c) => c.kind === "table");
  assert.equal(t.length, 1);
  assert.equal(t[0]!.content, table);
  assert.equal(t[0]!.pageStart, 3);
});

test("splits oversized tables by rows and repeats the header", () => {
  const rows = Array.from({ length: 400 }, (_, i) => `| row${i} | ${"x".repeat(30)} |`);
  const md = ["| name | value |", "| --- | --- |", ...rows].join("\n");
  const chunks = chunkBlocks([{ type: "table", text: md, page: 1 }]);
  assert.ok(chunks.length > 1);
  for (const c of chunks) {
    assert.ok(c.content.startsWith("| name | value |\n| --- | --- |"));
    assert.ok(c.content.length <= 5200);
  }
  const all = chunks.map((c) => c.content).join("\n");
  assert.ok(all.includes("row0 ") && all.includes("row399 "), "no rows lost");
});

test("splits long text, keeps every sentence, and overlaps neighbours", () => {
  const sentences = Array.from({ length: 80 }, (_, i) => `Sentence number ${i} is here for testing.`);
  const blocks = sentences.map((s) => para(s));
  const chunks = chunkBlocks(blocks);
  assert.ok(chunks.length > 1);
  for (const c of chunks) assert.ok(c.content.length <= 2200);
  const all = chunks.map((c) => c.content).join("\n");
  for (const s of sentences) assert.ok(all.includes(s), `missing: ${s}`);
  // overlap: the last paragraph of chunk 0 starts chunk 1
  const lastOf0 = chunks[0]!.content.split("\n\n").pop()!;
  assert.ok(chunks[1]!.content.startsWith(lastOf0));
});

test("hard-splits a single enormous unpunctuated paragraph", () => {
  const chunks = chunkBlocks([para("a".repeat(9000))]);
  assert.ok(chunks.length >= 4);
  assert.equal(chunks.map((c) => c.content).join("").length, 9000);
});

test("produces no chunks for empty input", () => {
  assert.deepEqual(chunkBlocks([]), []);
});
