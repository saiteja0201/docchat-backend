import assert from "node:assert/strict";
import { test } from "node:test";
import { normalize, verify } from "../src/helpers/citationVerifier";
import { buildPrompt } from "../src/helpers/promptBuilder";
import type { RetrievedChunk } from "../src/services/chat/retrievalService";

const chunk = (content: string, over: Partial<RetrievedChunk> = {}): RetrievedChunk => ({
  id: "c1",
  documentId: "d1",
  documentName: "doc.pdf",
  version: 1,
  pageStart: 2,
  pageEnd: 2,
  paged: true,
  kind: "text",
  section: null,
  content,
  similarity: 0.9,
  keywordMatch: true,
  score: 1,
  ...over,
});

const raw = (answer: string, citations: { source: string; quote: string }[]) => ({
  answerable: true,
  answer,
  citations,
});

test("normalize ignores case, punctuation, table pipes and whitespace", () => {
  assert.equal(normalize("| Pro |  $25 |\n| 20 |"), "pro 25 20");
});

test("accepts an exact quote and carries page, document and passage through", () => {
  const r = verify(raw("Net 30. [1]", [{ source: "S1", quote: "paid net 30" }]), [
    chunk("Invoices are paid net 30 days."),
  ]);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.citations[0]!.pageStart, 2);
    assert.equal(r.citations[0]!.documentName, "doc.pdf");
    assert.equal(r.citations[0]!.passage, "Invoices are paid net 30 days.");
  }
});

test("accepts a table-row quote even if the model drops the pipes", () => {
  const table = "| Plan | Price |\n| --- | --- |\n| Pro | $25 |";
  const r = verify(raw("Pro costs $25. [1]", [{ source: "S1", quote: "Pro $25" }]), [
    chunk(table, { kind: "table" }),
  ]);
  assert.ok(r.ok);
});

test("rejects a quote that is not in the source", () => {
  const r = verify(raw("90 days [1]", [{ source: "S1", quote: "refunds last ninety days" }]), [
    chunk("Refunds last 14 days."),
  ]);
  assert.equal(r.ok, false);
});

test("rejects a real quote attributed to the wrong source", () => {
  const r = verify(raw("x [1]", [{ source: "S2", quote: "refunds last 14 days" }]), [
    chunk("Refunds last 14 days."),
    chunk("Unrelated text here."),
  ]);
  assert.equal(r.ok, false);
});

test("rejects unknown source ids, tiny quotes, no citations, and dangling markers", () => {
  const chunks = [chunk("Refunds last 14 days.")];
  assert.equal(verify(raw("x [1]", [{ source: "S9", quote: "refunds last 14 days" }]), chunks).ok, false);
  assert.equal(verify(raw("x [1]", [{ source: "S1", quote: "14" }]), chunks).ok, false);
  assert.equal(verify(raw("x", []), chunks).ok, false);
  assert.equal(
    verify(raw("x [1] y [2]", [{ source: "S1", quote: "refunds last 14 days" }]), chunks).ok,
    false,
  );
});

test("rejects an answer with no inline marker even if citations are valid", () => {
  const r = verify(raw("14 days.", [{ source: "S1", quote: "refunds last 14 days" }]), [
    chunk("Refunds last 14 days."),
  ]);
  assert.equal(r.ok, false);
});

test("buildPrompt numbers sources S1.. and fences them with the nonce", () => {
  const p = buildPrompt(
    "q?",
    [chunk("alpha"), chunk("beta", { id: "c2", pageStart: 5, pageEnd: 6 })],
    "abc123",
  );
  assert.match(p, /<sources_abc123>/);
  assert.match(p, /id="S1" document="doc.pdf" page 2/);
  assert.match(p, /id="S2" document="doc.pdf" pages 5-6/);
  assert.ok(p.trim().endsWith("Question: q?"));
});
