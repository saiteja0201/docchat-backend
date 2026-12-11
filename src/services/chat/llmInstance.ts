import { config } from "../../../config/options";
import { createGeminiLlm } from "./geminiLlm";
import { createAnthropicLlm, Llm } from "./llmService";

let instance: Llm | null = null;

export function getLlm(): Llm {
  return (instance ??= config.LLM_PROVIDER === "gemini" ? createGeminiLlm() : createAnthropicLlm());
}

/** Tests inject a scripted model here. */
export function setLlm(llm: Llm | null) {
  instance = llm;
}
