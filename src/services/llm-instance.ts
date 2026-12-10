import { createAnthropicLlm, Llm } from "./llm";

let instance: Llm | null = null;

export function getLlm(): Llm {
  return (instance ??= createAnthropicLlm());
}

/** Tests inject a scripted model here. */
export function setLlm(llm: Llm | null) {
  instance = llm;
}
