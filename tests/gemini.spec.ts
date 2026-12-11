import assert from "node:assert/strict";
import { afterEach, before, describe, it } from "node:test";

process.env.DATABASE_URL ??= "postgres://x:x@localhost:1/x";
process.env.GEMINI_API_KEY = "test-key";
process.env.EMBEDDING_PROVIDER = "gemini";

type Call = { url: string; headers: Record<string, string>; body: any };
const realFetch = globalThis.fetch;
let calls: Call[] = [];

function mockFetch(respond: (call: Call) => unknown, status = 200) {
  calls = [];
  globalThis.fetch = (async (url: string, init: any) => {
    const call = { url, headers: init.headers, body: JSON.parse(init.body) };
    calls.push(call);
    return new Response(JSON.stringify(respond(call)), { status });
  }) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
});

let createGeminiLlm: typeof import("../src/services/chat/geminiLlm.js").createGeminiLlm;
let embedTexts: typeof import("../src/services/documents/embeddingService.js").embedTexts;
before(async () => {
  ({ createGeminiLlm } = await import("../src/services/chat/geminiLlm.js"));
  ({ embedTexts } = await import("../src/services/documents/embeddingService.js"));
});

describe("gemini provider", () => {
  it("forces the submit_answer function, offers no other tool, and parses its args", async () => {
    mockFetch(() => ({
      candidates: [
        {
          content: {
            parts: [
              {
                functionCall: {
                  name: "submit_answer",
                  args: {
                    answerable: true,
                    answer: "42 [1]",
                    citations: [{ source: "S1", quote: "the answer is 42" }],
                  },
                },
              },
            ],
          },
        },
      ],
    }));
    const out = await createGeminiLlm().answer({ system: "sys", prompt: "q" });
    assert.deepEqual(out, {
      answerable: true,
      answer: "42 [1]",
      citations: [{ source: "S1", quote: "the answer is 42" }],
    });
    const { url, headers, body } = calls[0]!;
    assert.match(url, /:generateContent$/);
    assert.equal(headers["x-goog-api-key"], "test-key");
    assert.equal(body.tools.length, 1);
    assert.equal(body.tools[0].functionDeclarations.length, 1);
    assert.equal(body.toolConfig.functionCallingConfig.mode, "ANY");
    assert.deepEqual(body.toolConfig.functionCallingConfig.allowedFunctionNames, ["submit_answer"]);
  });

  it("treats a reply with no function call as an error (never free text)", async () => {
    mockFetch(() => ({ candidates: [{ content: { parts: [{ text: "just trust me" }] } }] }));
    await assert.rejects(createGeminiLlm().answer({ system: "s", prompt: "q" }), /no structured answer/);
  });

  it("requests 1024-dim embeddings with the right task type and L2-normalises them", async () => {
    mockFetch((c) => ({
      embeddings: c.body.requests.map(() => ({ values: Array.from({ length: 1024 }, () => 2) })),
    }));
    const [v] = await embedTexts(["hello"], "query");
    const req = calls[0]!.body.requests[0];
    assert.equal(req.outputDimensionality, 1024);
    assert.equal(req.taskType, "RETRIEVAL_QUERY");
    assert.ok(Math.abs(Math.sqrt(v!.reduce((s, x) => s + x * x, 0)) - 1) < 1e-9);

    await embedTexts(["doc"], "document");
    assert.equal(calls[1]!.body.requests[0].taskType, "RETRIEVAL_DOCUMENT");
  });

  it("rejects wrong-sized embeddings", async () => {
    mockFetch(() => ({ embeddings: [{ values: [1, 2, 3] }] }));
    await assert.rejects(embedTexts(["x"], "document"), /expected 1024/);
  });
});
