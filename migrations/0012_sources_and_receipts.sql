-- 0012 — source provenance and retrieval receipts.
--
-- Two halves of the same promise: every wiki claim can be traced back to the
-- raw material it came from, and every cited answer can be replayed to the exact
-- page versions it saw.
--
--   * source        — the immutable original document, stored by value because
--                     it is the evidence. Derived pages may change; the source
--                     they were synthesized from must not.
--   * source_page   — provenance edge from a source to a page version. Tied to a
--                     version, not a page, for the same reason links are: which
--                     content was derived from which source must have an answer.
--   * retrieval_receipt / retrieval_receipt_hit — a record of one query and the
--                     ordered set of versions it returned.
--
-- Follows the AD-5 convention: tenant_id on every table, ENABLE + FORCE row
-- level security, one tenant_id policy.
--
-- Forward-only (NFR-35). Never edit this file once it has shipped.

-- ---------------------------------------------------------------------------
-- source — preserved originals.
-- ---------------------------------------------------------------------------
CREATE TABLE source (
  id             uuid        PRIMARY KEY,
  tenant_id      uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,

  title          text        NOT NULL,
  content        text        NOT NULL,
  content_type   text        NOT NULL DEFAULT 'text/markdown',
  uri            text,

  -- SHA-256 over the title, content type and content. Unique per tenant so
  -- re-ingesting the same document is idempotent rather than producing a second
  -- provenance root for identical material.
  content_digest text        NOT NULL,

  created_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT source_title_present CHECK (btrim(title) <> ''),
  CONSTRAINT source_content_present CHECK (content <> ''),
  CONSTRAINT source_content_type_shape CHECK (content_type ~ '^[a-z0-9][a-z0-9.+-]*/[a-z0-9][a-z0-9.+-]*$'),
  CONSTRAINT source_digest_shape CHECK (content_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT source_unique_per_tenant UNIQUE (tenant_id, content_digest)
);

CREATE INDEX source_tenant_created_idx ON source (tenant_id, created_at DESC);

ALTER TABLE source ENABLE ROW LEVEL SECURITY;
ALTER TABLE source FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON source
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- These tables are evidence: a source, a provenance edge, a retrieval receipt
-- and its ordered hits. Rewriting one after the fact would break the chain from
-- claim to original or make what an agent saw unprovable, so updates are
-- rejected the same way page_version updates are. Deletion still cascades when
-- the owning organization (or page) is deliberately removed.
CREATE FUNCTION evidence_is_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION
    '% is append-only: % (id %) rejected. Write a new record instead.',
    TG_TABLE_NAME, TG_OP, OLD.id
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER source_no_update
  BEFORE UPDATE ON source
  FOR EACH ROW EXECUTE FUNCTION evidence_is_append_only();

CREATE TRIGGER source_no_delete
  BEFORE DELETE ON source
  FOR EACH ROW
  WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION evidence_is_append_only();

-- ---------------------------------------------------------------------------
-- source_page — which source produced which page version.
-- ---------------------------------------------------------------------------
CREATE TABLE source_page (
  id         uuid        PRIMARY KEY,
  tenant_id  uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,

  source_id  uuid        NOT NULL REFERENCES source (id) ON DELETE CASCADE,
  version_id uuid        NOT NULL REFERENCES page_version (id) ON DELETE CASCADE,

  relation   text        NOT NULL DEFAULT 'derived-from',
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT source_page_relation_shape CHECK (relation ~ '^[a-z0-9][a-z0-9_-]*$'),
  CONSTRAINT source_page_unique UNIQUE (source_id, version_id, relation)
);

CREATE INDEX source_page_source_idx ON source_page (tenant_id, source_id);
CREATE INDEX source_page_version_idx ON source_page (tenant_id, version_id);

ALTER TABLE source_page ENABLE ROW LEVEL SECURITY;
ALTER TABLE source_page FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON source_page
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TRIGGER source_page_no_update
  BEFORE UPDATE ON source_page
  FOR EACH ROW EXECUTE FUNCTION evidence_is_append_only();

CREATE TRIGGER source_page_no_delete
  BEFORE DELETE ON source_page
  FOR EACH ROW
  WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION evidence_is_append_only();

-- ---------------------------------------------------------------------------
-- retrieval_receipt — one cited query, reproducible.
-- ---------------------------------------------------------------------------
CREATE TABLE retrieval_receipt (
  id              uuid        PRIMARY KEY,
  tenant_id       uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,

  query           text        NOT NULL,
  mode            text        NOT NULL,
  degraded_reason text,
  created_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT retrieval_receipt_mode CHECK (mode IN ('hybrid', 'lexical', 'semantic'))
);

CREATE INDEX retrieval_receipt_tenant_created_idx
  ON retrieval_receipt (tenant_id, created_at DESC);

ALTER TABLE retrieval_receipt ENABLE ROW LEVEL SECURITY;
ALTER TABLE retrieval_receipt FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON retrieval_receipt
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TRIGGER retrieval_receipt_no_update
  BEFORE UPDATE ON retrieval_receipt
  FOR EACH ROW EXECUTE FUNCTION evidence_is_append_only();

CREATE TRIGGER retrieval_receipt_no_delete
  BEFORE DELETE ON retrieval_receipt
  FOR EACH ROW
  WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION evidence_is_append_only();

-- ---------------------------------------------------------------------------
-- retrieval_receipt_hit — the ordered evidence set a receipt names.
-- ---------------------------------------------------------------------------
CREATE TABLE retrieval_receipt_hit (
  id            uuid        PRIMARY KEY,
  tenant_id     uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  receipt_id    uuid        NOT NULL REFERENCES retrieval_receipt (id) ON DELETE CASCADE,

  version_id    uuid        NOT NULL REFERENCES page_version (id) ON DELETE CASCADE,
  rank          integer     NOT NULL,
  score         double precision NOT NULL,
  lexical_rank  integer,
  semantic_rank integer,

  CONSTRAINT retrieval_receipt_hit_rank_positive CHECK (rank >= 1),
  CONSTRAINT retrieval_receipt_hit_unique UNIQUE (receipt_id, rank)
);

CREATE INDEX retrieval_receipt_hit_receipt_idx
  ON retrieval_receipt_hit (tenant_id, receipt_id, rank);

ALTER TABLE retrieval_receipt_hit ENABLE ROW LEVEL SECURITY;
ALTER TABLE retrieval_receipt_hit FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON retrieval_receipt_hit
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TRIGGER retrieval_receipt_hit_no_update
  BEFORE UPDATE ON retrieval_receipt_hit
  FOR EACH ROW EXECUTE FUNCTION evidence_is_append_only();

CREATE TRIGGER retrieval_receipt_hit_no_delete
  BEFORE DELETE ON retrieval_receipt_hit
  FOR EACH ROW
  WHEN (pg_trigger_depth() = 0)
  EXECUTE FUNCTION evidence_is_append_only();
