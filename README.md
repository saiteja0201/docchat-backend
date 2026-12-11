# Chat With Your Documents: backend

Express + Postgres (pgvector) API: auth, document upload/parse/chunk/embed, hybrid retrieval, cited answers.
The web app lives in the separate `frontend` repo.

## Run
```
cp .env.example .env          # set POSTGRES_PASSWORD (and API keys for real answers)
docker compose up -d db       # Postgres with pgvector on 127.0.0.1:55432
npm install
npm run dev                   # http://localhost:4000, migrations apply at boot
```
Update `DATABASE_URL` in `.env` to use the same password as `POSTGRES_PASSWORD`.

Full stack in Docker: `docker compose up --build` (backend on :4000).

## Scripts
`npm test` · `npm run typecheck` · `npm run lint` · `npm run build` / `npm start`

Needs `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` for real answers/embeddings; without them chat refuses with "unavailable".
Design rules are in `CLAUDE.md`.
