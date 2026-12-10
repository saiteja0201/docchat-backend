import dotenv from "dotenv";
import path from "node:path";
import { z } from "zod";

// Local dev: .env sits at the repo root (../../ from config/, ../../../ from build/config/).
// dotenv never overrides variables that are already set, so loading both is safe.
// In Docker, compose injects the variables instead and no file is needed.
for (const rel of ["../../.env", "../../../.env"]) {
  dotenv.config({ path: path.resolve(__dirname, rel) });
}

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().default(4000),
  APP_ORIGIN: z.string().default("http://localhost:3000"),
  COOKIE_SECURE: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  UPLOAD_DIR: z.string().default("./uploads"),
  MAX_UPLOAD_MB: z.coerce.number().default(25),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANSWER_MODEL: z.string().default("claude-sonnet-5-5"),
  REWRITE_MODEL: z.string().default("claude-haiku-5-5"),
  // Coarse relevance gate: below this best cosine similarity (and no keyword hit) we refuse
  // without calling the model. Provider-dependent; tune against /eval.
  RETRIEVAL_MIN_SIM: z.coerce.number().default(0.2),
  EMBEDDING_PROVIDER: z.enum(["openai", "voyage", "fake"]).default("openai"),
  OPENAI_API_KEY: z.string().optional(),
  VOYAGE_API_KEY: z.string().optional(),
  EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsed.data;
