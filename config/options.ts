import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

// Local dev: read .env from this project's root. Found by walking up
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
dotenv.config({ path: path.join(root, ".env") });

const schema = z.object({
  // Either DATABASE_URL, or the discrete DB_* variables below (DATABASE_URL wins if both are set).
  DATABASE_URL: z.string().optional(),
  DB_HOST: z.string().optional(),
  DB_PORT: z.coerce.number().default(5432),
  DB_NAME: z.string().default("docchat"),
  DB_USER: z.string().optional(),
  DB_PASSWORD: z.string().optional(),
  // Optional Postgres schema to keep this app's tables in (created at boot if missing).
  DB_SCHEMA: z
    .string()
    .regex(/^[a-z_][a-z0-9_]*$/i, "DB_SCHEMA must be a plain identifier")
    .optional(),
  DB_MIN_CLIENTS: z.coerce.number().int().min(0).default(0),
  DB_MAX_CLIENTS: z.coerce.number().int().min(1).default(10),
  PORT: z.coerce.number().default(4000),
  APP_ORIGIN: z.string().default("http://localhost:3000"),
  COOKIE_SECURE: z
    .string()
    .default("false")
    .transform((v) => v === "true"),
  UPLOAD_DIR: z.string().default("./uploads"),
  MAX_UPLOAD_MB: z.coerce.number().default(25),
  // Which model writes the cited answers. "gemini" has a free API tier (Google AI Studio key).
  LLM_PROVIDER: z.enum(["anthropic", "gemini"]).default("anthropic"),
  ANTHROPIC_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_ANSWER_MODEL: z.string().default("gemini-2.5-flash"),
  GEMINI_EMBEDDING_MODEL: z.string().default("gemini-embedding-001"),
  ANSWER_MODEL: z.string().default("claude-sonnet-5-5"),
  REWRITE_MODEL: z.string().default("claude-haiku-5-5"),
  // Coarse relevance gate: below this best cosine similarity (and no keyword hit) we refuse
  // without calling the model. Provider-dependent; tune against /eval.
  RETRIEVAL_MIN_SIM: z.coerce.number().default(0.2),
  EMBEDDING_PROVIDER: z.enum(["openai", "voyage", "gemini", "fake"]).default("openai"),
  OPENAI_API_KEY: z.string().optional(),
  VOYAGE_API_KEY: z.string().optional(),
  EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

if (!parsed.data.DATABASE_URL && !(parsed.data.DB_HOST && parsed.data.DB_USER)) {
  console.error("Invalid environment: set DATABASE_URL, or DB_HOST + DB_USER (+ DB_PASSWORD).");
  process.exit(1);
}

export const config = parsed.data;
