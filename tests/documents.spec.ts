/**
 * End-to-end tests against a real Postgres (DATABASE_URL) using the offline
 * "fake" embedder. They cover the product promises: privacy between users,
 * versioning, hard deletion, and refusing unreadable files.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import { PDFDocument, StandardFonts } from "pdf-lib";

process.env.EMBEDDING_PROVIDER = "fake";
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "docchat-test-"));

let base = "";
let server: import("node:http").Server;
let pool: typeof import("../src/utils/dbUtil.js").pool;
const stamp = Date.now();
const emailA = `a-${stamp}@test.local`;
const emailB = `b-${stamp}@test.local`;

type Session = { cookie: string };

async function pdf(lines: string[]) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  lines.forEach((t, i) => page.drawText(t, { x: 72, y: 720 - i * 16, size: 11, font }));
  return Buffer.from(await doc.save());
}

async function signup(email: string): Promise<Session> {
  const res = await fetch(`${base}/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "correct-horse-battery" }),
  });
  assert.equal(res.status, 201);
  return { cookie: res.headers.get("set-cookie")!.split(";")[0]! };
}

async function upload(s: Session, name: string, data: Buffer, replaceId?: string) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(data)]), name);
  if (replaceId) form.append("replaceId", replaceId);
  const res = await fetch(`${base}/documents`, { method: "POST", headers: { cookie: s.cookie }, body: form });
  return { status: res.status, body: (await res.json()) as any };
}

async function list(s: Session) {
  const res = await fetch(`${base}/documents`, { headers: { cookie: s.cookie } });
  return ((await res.json()) as any).documents as any[];
}

async function waitFor(s: Session, id: string, status: string) {
  for (let i = 0; i < 100; i++) {
    const d = (await list(s)).find((x) => x.id === id);
    if (d?.status === status) return d;
    if (d?.status === "failed" && status !== "failed") assert.fail(`failed: ${d.error}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${status}`);
}

const chunkCount = async (docId: string) =>
  (await pool.query("SELECT count(*)::int n FROM chunks WHERE document_id = $1", [docId])).rows[0].n;

let A: Session;
let B: Session;

before(async () => {
  const { createApp } = await import("../src/app.js");
  const { migrate } = await import("../src/utils/migrate.js");
  ({ pool } = await import("../src/utils/dbUtil.js"));
  await migrate();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  A = await signup(emailA);
  B = await signup(emailB);
});

after(async () => {
  await pool.query("DELETE FROM users WHERE email = ANY($1)", [[emailA, emailB]]);
  server.close();
  await pool.end();
  fs.rmSync(process.env.UPLOAD_DIR!, { recursive: true, force: true });
});

const policyV1Promise = pdf([
  "Refund Policy",
  "Customers may request a refund within 14 days of purchase.",
  "Refunds are issued to the original payment method within 30 days.",
]);
const policyV1 = () => policyV1Promise;
const policyV2 = () =>
  pdf([
    "Refund Policy",
    "Customers may request a refund within 60 days of purchase.",
    "Refunds are issued to the original payment method within 10 days.",
  ]);

let docV1: any;
let docV2: any;

test("upload is indexed and reaches 'ready' with chunks", async () => {
  const { status, body } = await upload(A, "policy.pdf", await policyV1());
  assert.equal(status, 202);
  docV1 = await waitFor(A, body.document.id, "ready");
  assert.equal(docV1.pageCount, 1);
  assert.ok((await chunkCount(docV1.id)) >= 1);
});

test("PRIVACY: another user cannot see or delete the document", async () => {
  assert.deepEqual(await list(B), []);
  const res = await fetch(`${base}/documents/${docV1.id}`, {
    method: "DELETE",
    headers: { cookie: B.cookie },
  });
  assert.equal(res.status, 404);
  // still intact for the owner
  assert.equal((await list(A)).length, 1);
  assert.ok((await chunkCount(docV1.id)) >= 1);
});

test("unauthenticated requests are rejected", async () => {
  assert.equal((await fetch(`${base}/documents`)).status, 401);
});

test("same name needs explicit replace; identical file is rejected", async () => {
  const conflict = await upload(A, "Policy.PDF", await policyV2());
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, "name_conflict");
  assert.equal(conflict.body.existing.id, docV1.id);

  const dupe = await upload(A, "other-name.pdf", await policyV1());
  assert.equal(dupe.status, 409);
  assert.equal(dupe.body.code, "duplicate");
});

test("VERSIONING: replacing retires the old version's chunks and file", async () => {
  const oldPath = (await pool.query("SELECT storage_path FROM documents WHERE id=$1", [docV1.id])).rows[0]
    .storage_path;
  assert.ok(fs.existsSync(oldPath));

  const { status, body } = await upload(A, "policy.pdf", await policyV2(), docV1.id);
  assert.equal(status, 202);
  docV2 = await waitFor(A, body.document.id, "ready");
  assert.equal(docV2.version, 2);

  const visible = await list(A);
  assert.deepEqual(
    visible.map((d) => d.id),
    [docV2.id],
  ); // v1 no longer listed
  assert.equal(await chunkCount(docV1.id), 0); // nothing from v1 is searchable
  assert.ok((await chunkCount(docV2.id)) >= 1);
  assert.ok(!fs.existsSync(oldPath));
  const text = (
    await pool.query("SELECT content FROM chunks WHERE user_id = (SELECT id FROM users WHERE email=$1)", [
      emailA,
    ])
  ).rows
    .map((r) => r.content)
    .join(" ");
  assert.ok(text.includes("60 days") && !text.includes("14 days"));
});

test("unreadable (scanned/blank) PDF fails with a clear reason and replaces nothing", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]); // no text at all
  const blank = Buffer.from(await doc.save());
  const { status, body } = await upload(A, "scan.pdf", blank);
  assert.equal(status, 202);
  const failed = await waitFor(A, body.document.id, "failed");
  assert.match(failed.error, /scanned|no readable text/i);
  assert.equal(await chunkCount(failed.id), 0);
});

test("failed replacement leaves the current version live, and deleting it doesn't remove that version", async () => {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const blank = Buffer.from(await doc.save());
  const { body } = await upload(A, "policy.pdf", blank, docV2.id);
  const failed = await waitFor(A, body.document.id, "failed");

  assert.equal((await list(A)).find((d) => d.id === docV2.id)?.status, "ready");
  assert.ok((await chunkCount(docV2.id)) >= 1);

  const del = await fetch(`${base}/documents/${failed.id}`, {
    method: "DELETE",
    headers: { cookie: A.cookie },
  });
  assert.equal(del.status, 200);
  assert.equal((await list(A)).find((d) => d.id === docV2.id)?.status, "ready");
});

test("rejects unsupported content regardless of name or claimed type", async () => {
  const exe = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200, 1)]);
  assert.equal((await upload(A, "malware.pdf", exe)).status, 415);
  assert.equal((await upload(A, "notes.txt", Buffer.from([0, 1, 2, 3, 0, 255]))).status, 415);
});

test("text and markdown files are indexed", async () => {
  const md = Buffer.from(
    "# Onboarding\n\nNew hires receive a laptop on day one and complete security training in week one.\n\n| Item | Owner |\n| --- | --- |\n| Laptop | IT |\n",
  );
  const { status, body } = await upload(A, "onboarding.md", md);
  assert.equal(status, 202);
  const d = await waitFor(A, body.document.id, "ready");
  const kinds = (await pool.query("SELECT kind FROM chunks WHERE document_id=$1", [d.id])).rows.map(
    (r) => r.kind,
  );
  assert.ok(kinds.includes("table"));
});

test("HARD DELETE: rows, chunks, embeddings and the file are gone", async () => {
  const row = (await pool.query("SELECT storage_path FROM documents WHERE id=$1", [docV2.id])).rows[0];
  assert.ok(fs.existsSync(row.storage_path));
  const res = await fetch(`${base}/documents/${docV2.id}`, {
    method: "DELETE",
    headers: { cookie: A.cookie },
  });
  assert.equal(res.status, 200);

  assert.equal(
    (await pool.query("SELECT 1 FROM documents WHERE id = ANY($1)", [[docV1.id, docV2.id]])).rowCount,
    0,
  );
  assert.equal(await chunkCount(docV2.id), 0);
  assert.ok(!fs.existsSync(row.storage_path));
  // deleting again is a 404, not an error
  const again = await fetch(`${base}/documents/${docV2.id}`, {
    method: "DELETE",
    headers: { cookie: A.cookie },
  });
  assert.equal(again.status, 404);
});
