import { config } from "../../../config/options";
import { ANSWER_TOOL, Llm, parseRaw } from "./llmService";

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";

type Part = { text?: string; functionCall?: { name?: string; args?: unknown } };
type GenerateResponse = { candidates?: { content?: { parts?: Part[] } }[] };

async function generate(body: unknown): Promise<GenerateResponse> {
  const key = config.GEMINI_API_KEY;
  if (!key) throw new Error("GEMINI_API_KEY is not configured");
  // Free-tier quotas are tight; back off on rate limits a few times.
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}/${config.GEMINI_ANSWER_MODEL}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (res.ok) return (await res.json()) as GenerateResponse;
    if (attempt < 3 && (res.status === 429 || res.status >= 500)) {
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }
    throw new Error(`Gemini request failed (${res.status})`);
  }
}

/**
 * Same contract as the Anthropic provider: a forced `submit_answer` function call whose arguments
 * are parsed defensively and then verified server-side. No other tools are offered.
 */
export function createGeminiLlm(): Llm {
  return {
    async answer({ system, prompt, feedback }) {
      const contents: { role: "user" | "model"; parts: { text: string }[] }[] = [
        { role: "user", parts: [{ text: prompt }] },
      ];
      if (feedback) {
        contents.push({ role: "model", parts: [{ text: "I'll fix the citations and resubmit." }] });
        contents.push({ role: "user", parts: [{ text: feedback }] });
      }
      const res = await generate({
        systemInstruction: { parts: [{ text: system }] },
        contents,
        tools: [
          {
            functionDeclarations: [
              {
                name: ANSWER_TOOL.name,
                description: ANSWER_TOOL.description,
                parameters: ANSWER_TOOL.input_schema,
              },
            ],
          },
        ],
        toolConfig: { functionCallingConfig: { mode: "ANY", allowedFunctionNames: [ANSWER_TOOL.name] } },
        generationConfig: { maxOutputTokens: 1500 },
      });
      const call = res.candidates?.[0]?.content?.parts?.find((p) => p.functionCall)?.functionCall;
      if (!call) throw new Error("Model returned no structured answer");
      return parseRaw(call.args);
    },

    async condense(history, question) {
      const transcript = history
        .slice(-6)
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, 600)}`)
        .join("\n");
      const res = await generate({
        systemInstruction: {
          parts: [
            {
              text: "Rewrite the user's latest question as a single standalone search question, resolving pronouns and references using the conversation. Output only the rewritten question. If it is already standalone, output it unchanged. Do not answer it.",
            },
          ],
        },
        contents: [
          { role: "user", parts: [{ text: `Conversation:\n${transcript}\n\nLatest question: ${question}` }] },
        ],
        generationConfig: { maxOutputTokens: 200 },
      });
      const out = (res.candidates?.[0]?.content?.parts?.find((p) => p.text)?.text ?? "").trim();
      return out && out.length < 500 ? out : question;
    },
  };
}
