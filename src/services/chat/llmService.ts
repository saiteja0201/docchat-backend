import Anthropic from "@anthropic-ai/sdk";
import { config } from "../../../config/options";

/** What the model returns for a question, before we verify any of it. */
export type RawAnswer = {
  answerable: boolean;
  answer: string;
  citations: { source: string; quote: string }[];
};

export type AnswerRequest = {
  system: string;
  /** User turn: the question plus delimited sources. */
  prompt: string;
  /** Extra corrective turn used on the single retry. */
  feedback?: string;
};

export interface Llm {
  answer(req: AnswerRequest): Promise<RawAnswer>;
  /** Rewrite a follow-up into a standalone question. May throw; callers fall back. */
  condense(history: { role: "user" | "assistant"; content: string }[], question: string): Promise<string>;
}

export const ANSWER_TOOL = {
  name: "submit_answer",
  description: "Submit the final answer with verbatim supporting quotes.",
  input_schema: {
    type: "object" as const,
    properties: {
      answerable: {
        type: "boolean",
        description: "true only if the sources contain enough information to answer fully and correctly",
      },
      answer: {
        type: "string",
        description:
          "The answer in plain text, using [1], [2] markers that match the order of `citations`. Empty if not answerable.",
      },
      citations: {
        type: "array",
        items: {
          type: "object",
          properties: {
            source: { type: "string", description: "Source id such as S1" },
            quote: {
              type: "string",
              description: "Verbatim, contiguous excerpt from that source (max 300 chars)",
            },
          },
          required: ["source", "quote"],
        },
      },
    },
    required: ["answerable", "answer", "citations"],
  },
};

export function createAnthropicLlm(): Llm {
  if (!config.ANTHROPIC_API_KEY) {
    return {
      async answer() {
        throw new Error("ANTHROPIC_API_KEY is not configured");
      },
      async condense() {
        throw new Error("ANTHROPIC_API_KEY is not configured");
      },
    };
  }
  const client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, timeout: 60_000, maxRetries: 2 });

  return {
    async answer({ system, prompt, feedback }) {
      const messages: Anthropic.MessageParam[] = [{ role: "user", content: prompt }];
      if (feedback) {
        messages.push({ role: "assistant", content: "I'll fix the citations and resubmit." });
        messages.push({ role: "user", content: feedback });
      }
      const res = await client.messages.create({
        model: config.ANSWER_MODEL,
        max_tokens: 1500,
        system,
        messages,
        // A forced output-formatting tool: gives validated JSON, has no side effects.
        tools: [ANSWER_TOOL],
        tool_choice: { type: "tool", name: ANSWER_TOOL.name },
      });
      const block = res.content.find((b) => b.type === "tool_use");
      if (!block || block.type !== "tool_use") throw new Error("Model returned no structured answer");
      return parseRaw(block.input);
    },

    async condense(history, question) {
      const transcript = history
        .slice(-6)
        .map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, 600)}`)
        .join("\n");
      const res = await client.messages.create({
        model: config.REWRITE_MODEL,
        max_tokens: 200,
        system:
          "Rewrite the user's latest question as a single standalone search question, resolving pronouns and references using the conversation. Output only the rewritten question. If it is already standalone, output it unchanged. Do not answer it.",
        messages: [{ role: "user", content: `Conversation:\n${transcript}\n\nLatest question: ${question}` }],
      });
      const text = res.content.find((b) => b.type === "text");
      const out = text && text.type === "text" ? text.text.trim() : "";
      return out && out.length < 500 ? out : question;
    },
  };
}

/** Defensive parse: the model's JSON is still untrusted input to our code. */
export function parseRaw(input: unknown): RawAnswer {
  const o = (input ?? {}) as Record<string, unknown>;
  const citations = Array.isArray(o.citations) ? o.citations : [];
  return {
    answerable: o.answerable === true,
    answer: typeof o.answer === "string" ? o.answer : "",
    citations: citations
      .map((c) => c as Record<string, unknown>)
      .filter((c) => typeof c.source === "string" && typeof c.quote === "string")
      .map((c) => ({ source: c.source as string, quote: c.quote as string })),
  };
}
