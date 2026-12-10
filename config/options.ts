import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

// Local dev: read backend/.env, then the repo-root .env (used by docker compose). Found by walking up
// to this package's package.json, so it works from src (tsx) and from build/ alike and never reads
// a .env outside the repo. dotenv doesn't override variables already set, so real env vars win.
// In Docker, compose injects the variables and no file is needed.
function backendRoot(): string {
  let dir = __dirname;
  while (!fs.existsSync(path.join(dir, "package.json"))) {
    const parent = path.dirname(dir);
    if (parent === dir) return process.cwd();
    dir = parent;
  }
  return dir;
}
const root = backendRoot();
for (const file of [path.join(root, ".env"), path.join(root, "..", ".env")]) {
  dotenv.config({ path: file });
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
