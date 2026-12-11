# CLAUDE.md — project rules for AI assistants

Product: multi-user "chat with your documents" app (RAG). Users upload private
documents and ask questions; answers must be grounded and cited. See README for
the full design.

## Stack
TypeScript everywhere. `frontend` = Next.js (App Router) + Tailwind. `backend` =
Express. Postgres + pgvector. The browser talks only to the web origin; `/api/*` is
proxied to Express (cookies stay same-origin).

## Folder structure (mirrors our fin_crm_app / fin_crm_webapp conventions)
```
backend/
  config/options.ts          env parsing (single source of config)
  migrations/                forward-only SQL, applied at boot
  src/app.ts                 builds + starts the Express app
  src/controllers/<domain>/  Express routers, thin: validate -> call service -> respond
  src/services/<domain>/     business logic + SQL (auth, documents, chat)
  src/schemas/<domain>/      request validation (zod)
  src/helpers/               pure domain logic (chunker, parse/, citationVerifier, promptBuilder)
  src/constants/ utils/ types/ jobs/ queues/
  tests/*.spec.ts            run with `npm test` (node:test via tsx)
frontend/
  src/app/                   Next routes only; each page just renders a screen
  src/screens/<area>/        page-level components
  src/components/<area>/     feature components      src/ui/  generic UI pieces
  src/context/ hooks/ helpers/ constants/ utils/
```
(`fin_crm_webapp` is Vite, so its `navigators/` has no equivalent here; Next's
file-based `src/app` routing replaces it.)

## Non-negotiable invariants
1. **Tenant isolation.** Every DB function that touches documents, chunks,
   conversations or messages takes `userId` as a required argument and filters
   on it in SQL. Never add a lookup-by-id helper without an owner. Not-yours and
   does-not-exist both return 404.
2. **No unsupported answers.** The answer pipeline must refuse when retrieval is
   weak, and every citation must be verified server-side (chunk was retrieved AND
   the quoted text appears in it) before it reaches the client.
3. **Documents are untrusted input.** Retrieved text goes into the prompt as
   data inside a per-request random delimiter, the model gets no action tools (only a
   forced `submit_answer` output schema with no side effects), and the UI renders
   model output as plain text only: no markdown, links or images.
4. **Hard delete.** Deleting removes rows, embeddings, stored citations and the
   file on disk, in one transaction + file removal.
5. **Versioning.** Superseding a document and activating the new one happen in
   one transaction; retrieval filters `status = 'ready'`.
6. **No secrets in the repo.** Config comes from env (`.env` is gitignored;
   `.env.example` has placeholders only).

## Working style
- Run `npm run typecheck` before committing. Add a test for any isolation,
  citation-verification or deletion change.
- Small commits with meaningful messages; the history is part of the deliverable.
- Prefer boring and explicit over clever. Don't add features outside the plan
  without saying why.
- When unsure about a library API, read its docs/types rather than guessing.
