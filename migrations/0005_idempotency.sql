-- 0005 — idempotency keys (FR-167).
--
-- A replayed Idempotency-Key returns the original response rather than repeating
-- the effect.
--
-- SCOPED PER TENANT, deliberately. A globally-scoped key lets one tenant's key
-- collide with another's — at best a confusing conflict, at worst one tenant
-- receiving a response belonging to another. That is a cross-tenant leak through
-- a header nobody classifies as security-relevant, so the key is part of the
-- primary key rather than unique on its own.
--
-- Forward-only (NFR-35). Never edit once shipped.

CREATE TABLE idempotency_key (
  tenant_id     uuid        NOT NULL,
  key           text        NOT NULL,
  method        text        NOT NULL,
  path          text        NOT NULL,
  -- Digest of the request body: replaying a key with DIFFERENT content is a
  -- caller bug, not a retry, and must be rejected rather than served a response
  -- that does not correspond to what was asked.
  request_hash  text        NOT NULL,
  status_code   integer     NOT NULL,
  response_body jsonb       NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (tenant_id, key)
);

-- Keys expire after IDEMPOTENCY_RETENTION_HOURS, swept by the worker
-- (packages/audit/src/internal/idempotency-cleanup.ts). Retention is short and
-- the records are NON-EVIDENTIARY: a stored response is a retry convenience, not
-- audit evidence, so this does not interact with FR-228's audit floor. If that
-- ever changes, revisit alongside Story 1.5.
CREATE INDEX idempotency_key_expiry_idx ON idempotency_key (created_at);

ALTER TABLE idempotency_key ENABLE ROW LEVEL SECURITY;
ALTER TABLE idempotency_key FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON idempotency_key
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
