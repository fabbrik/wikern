-- 0006 — audit retention floor (FR-228).
--
-- The floor is 400 DAYS, ratified 2026-08-06 (OQ-17). Named in
-- packages/shared/src/retention.ts as RETENTION_FLOOR_DAYS; the two must agree.
--
-- Driven by UJ-4, "the auditor who arrives eleven months later": that journey must
-- work against the DEFAULT rather than require a tenant to configure upward.
--
-- Forward-only (NFR-35). Never edit once shipped.

-- ── Retention lives OUTSIDE the record it protects ──────────────────────────
--
-- audit_event is append-only: 0004 installs a trigger that raises on UPDATE, and
-- REVOKE backs it up. A retained_until COLUMN on that table could therefore never
-- be changed — but FR-230 requires exactly that: "the originating record's
-- retention extends to cover every request that reused it". A decision written on
-- day 1 and reused on day 300 must survive to day 700.
--
-- Weakening the trigger with a column-level exception would make append-only
-- conditional, and every future reader would have to reason about which columns
-- are really immutable. So retention is mutable metadata ABOUT a record, stored
-- separately, and the ledger stays absolutely immutable.
--
-- Second benefit: retained_until stays out of record_hash. Retention is an
-- operational property, not evidence — including it would make a legitimate
-- extension look like tampering.

CREATE TABLE record_retention (
  tenant_id      uuid        NOT NULL,
  record_type    text        NOT NULL CHECK (record_type IN ('audit_event', 'retrieval_decision')),
  record_id      uuid        NOT NULL,
  retained_until timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (tenant_id, record_type, record_id)
);

-- Supports "what is expired now" without scanning retained rows, which are the
-- overwhelming majority for the life of the floor.
CREATE INDEX record_retention_expiry_idx
  ON record_retention (record_type, retained_until);

ALTER TABLE record_retention ENABLE ROW LEVEL SECURITY;
ALTER TABLE record_retention FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON record_retention
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);


-- ── Per-tenant configuration, upward only ───────────────────────────────────
--
-- The CHECK is not redundant with the application check. It is what stops a
-- migration, a support script, or a future admin surface writing a value the
-- application layer would have refused. FR-228's point is that NO configuration
-- change can destroy evidence; an application-only guard guards only
-- well-behaved code.

CREATE TABLE tenant_retention (
  tenant_id      uuid        PRIMARY KEY,
  retention_days integer     NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT tenant_retention_at_or_above_floor CHECK (retention_days >= 400)
);

ALTER TABLE tenant_retention ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_retention FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON tenant_retention
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
