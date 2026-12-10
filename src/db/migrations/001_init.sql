CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Server-side sessions: only the SHA-256 of the token is stored, so a DB leak
-- does not yield usable cookies, and logout/revocation is immediate.
CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,
  version       int  NOT NULL DEFAULT 1,
  supersedes_id uuid REFERENCES documents(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'processing'
                CHECK (status IN ('processing','ready','failed','superseded')),
  error         text,
  content_hash  text NOT NULL,
  mime_type     text NOT NULL,
  size_bytes    bigint NOT NULL,
  page_count    int,
  storage_path  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_user_idx ON documents(user_id, status);
CREATE INDEX documents_user_name_idx ON documents(user_id, lower(name));

-- user_id is deliberately denormalised onto chunks so that every retrieval
-- query can filter by owner directly, with no join that could be forgotten.
CREATE TABLE chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ordinal     int  NOT NULL,
  page_start  int  NOT NULL,
  page_end    int  NOT NULL,
  kind        text NOT NULL DEFAULT 'text' CHECK (kind IN ('text','table')),
  section     text,
  content     text NOT NULL,
  embedding   vector(1024),
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
CREATE INDEX chunks_user_idx ON chunks(user_id);
CREATE INDEX chunks_doc_idx ON chunks(document_id);
CREATE INDEX chunks_tsv_idx ON chunks USING gin(tsv);
CREATE INDEX chunks_embedding_idx ON chunks USING hnsw (embedding vector_cosine_ops);

CREATE TABLE conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_user_idx ON conversations(user_id, created_at DESC);

CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user','assistant')),
  content         text NOT NULL,
  -- verified citations: [{documentId, documentName, version, page, quote}]
  -- Names/quotes are copied here so history stays readable; they are purged
  -- when the source document is deleted (see documents service).
  citations       jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conv_idx ON messages(conversation_id, created_at);
