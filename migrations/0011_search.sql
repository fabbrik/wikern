-- 0011 — hybrid search: lexical (Postgres FTS) and semantic (pgvector).
--
-- Shaped by the immutability trigger from 0010. A version cannot be UPDATEd, so
-- the usual "add a tsvector column and backfill it" is unavailable — and that
-- constraint pushes toward the design the product wanted anyway:
--
--   * The lexical vector is a GENERATED column. Postgres computes it during the
--     INSERT that writes the version, so it exists without an UPDATE ever
--     happening and cannot drift from the content it indexes. Drift is
--     structurally impossible rather than prevented by discipline.
--
--   * Embeddings live in their own table. They cannot be generated inline (they
--     come from a model, over a network, slowly), and they are re-derivable:
--     a better model tomorrow means new embeddings for the same, unchanged
--     versions. A separate append-only table makes "re-embed the corpus" an
--     insert rather than a rewrite of immutable history.
--
-- This is the architecture's own claim made concrete: derived artifacts are
-- traceable to a specific page version and are never confused with the source.
--
-- Forward-only (NFR-35). Never edit this file once it has shipped.

-- ---------------------------------------------------------------------------
-- Lexical: a generated tsvector over title and body.
-- ---------------------------------------------------------------------------

-- 'english' is a deliberate, recorded limitation, not a default nobody thought
-- about. A per-tenant or per-page language would change this to a regconfig
-- column, which is a schema change plus a reindex — cheap to do later, and not
-- worth carrying the complexity before a second language actually exists.
--
-- Weight A on title, B on body: a query matching a page's title should outrank
-- one that merely mentions the term in passing, which is what ts_rank reads
-- these weights for.
ALTER TABLE page_version
  ADD COLUMN search_vector tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(body,  '')), 'B')
  ) STORED;

-- GIN is the right index for tsvector search: slower to build, much faster to
-- query, and versions are written once and read many times.
CREATE INDEX page_version_search_idx ON page_version USING gin (search_vector);

-- ---------------------------------------------------------------------------
-- Semantic: embeddings, one row per (version, model).
-- ---------------------------------------------------------------------------
CREATE TABLE page_version_embedding (
  id            uuid        PRIMARY KEY,
  tenant_id     uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,

  version_id    uuid        NOT NULL REFERENCES page_version (id) ON DELETE CASCADE,

  -- The model that produced this vector. Part of the key, because vectors from
  -- different models are not comparable — mixing them in one similarity search
  -- returns nonsense that looks like results. Storing the name makes the mistake
  -- detectable instead of silent.
  model         text        NOT NULL,

  -- 1536 dimensions: pgvector requires a fixed width per column, and this matches
  -- the most common embedding size. A model with a different width needs a new
  -- column or table — an explicit migration, which is preferable to a silently
  -- truncated vector.
  embedding     vector(1536) NOT NULL,

  created_at    timestamptz NOT NULL DEFAULT now(),

  -- One vector per version per model. Re-embedding with the same model is
  -- therefore an upsert rather than a duplicate, and re-embedding with a NEW
  -- model adds a row without disturbing the old one — so a model migration can
  -- run alongside live traffic and be cut over when it is complete.
  CONSTRAINT page_version_embedding_unique UNIQUE (version_id, model),
  CONSTRAINT page_version_embedding_model_shape CHECK (model <> '')
);

-- HNSW over cosine distance. Chosen over IVFFlat because it needs no training
-- step and no "build the index only after you have enough rows" caveat — an
-- empty corpus that grows one page at a time is exactly this project's normal
-- case, and IVFFlat degrades badly there.
--
-- Cosine specifically: embedding models return direction-normalised vectors where
-- magnitude carries no meaning, so L2 distance would rank on an artefact.
CREATE INDEX page_version_embedding_hnsw_idx
  ON page_version_embedding
  USING hnsw (embedding vector_cosine_ops);

-- Answers "which versions still need embedding?" without scanning the vectors.
CREATE INDEX page_version_embedding_lookup_idx
  ON page_version_embedding (tenant_id, version_id, model);

ALTER TABLE page_version_embedding ENABLE ROW LEVEL SECURITY;
ALTER TABLE page_version_embedding FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON page_version_embedding
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
