import { z } from "zod";
import { MAX_QUESTION_CHARS } from "../../constants/limits";

export const chatBodySchema = z.object({
  question: z
    .string()
    .trim()
    .min(1, "Ask a question.")
    .max(MAX_QUESTION_CHARS, "Question is too long."),
  conversationId: z.string().uuid().optional(),
});
