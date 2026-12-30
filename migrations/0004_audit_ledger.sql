-- 0004 — append-only, hash-chained audit ledger (FR-151, AD-18).
--
-- The chain exists from the FIRST record. PRD §2.4 names decision-time-recorded,
-- externally verifiable evidence as a defensible asset and requires hash-chained
-- records "from the first schema"; records written before a chain exists cannot
-- be retro-chained honestly. FR-229's exportable verification artifact, signed
-- export and third-party gap detection remain V1.
--
-- Forward-only (NFR-35). Never edit once shipped.

CREATE TABLE audit_event (
  id                uuid        PRIMARY KEY,
  tenant_id         uuid        NOT NULL,

  -- Per-tenant monotonic, gap-free. Computed as MAX+1 inside a per-tenant
  -- advisory lock, NOT from a Postgres sequence: nextval() is not transactional,
  -- so a rolled-back transaction would consume a number and leave a permanent
  -- gap that the verifier — correctly — reports as tampering.
  sequence          bigint      NOT NULL CHECK (sequence >= 1),

  -- Genesis uses a documented constant, never NULL: with NULL, "this is the
  -- start of the chain" and "this record's predecessor is missing" cannot be
  -- distinguished.
  previous_hash     text        NOT NULL CHECK (length(previous_hash) = 64),
  record_hash       text        NOT NULL CHECK (length(record_hash) = 64),
  chain_version     integer     NOT NULL,

  actor_type        text        NOT NULL,
  actor_id          text        NOT NULL,
  action            text        NOT NULL,
  resource_type     text        NOT NULL,
  resource_id       text        NOT NULL,
  resource_version  bigint,
  occurred_at       timestamptz NOT NULL,

  -- NFR-24: content by reference and hash, NEVER by value. changed_fields holds
  -- field NAMES only. Storing values here would both violate NFR-24 and place
  -- content outside FR-238's erasure boundary.
  before_hash       text,
  after_hash        text,
  -- Digests of any inlined evidence content. In the hashed field set, so
  -- preserved content cannot be rewritten without breaking the chain.
  preserved_before_hash text,
  preserved_after_hash  text,
  changed_fields    text[]      NOT NULL DEFAULT '{}',
  correlation_id    text,

  -- True only when the evidence-preservation setting was on, so a reader can
  -- tell which regime produced the record.
  evidence_preserved boolean    NOT NULL DEFAULT false,
  preserved_before   jsonb,
  preserved_after    jsonb,

  CONSTRAINT audit_event_tenant_sequence_unique UNIQUE (tenant_id, sequence),
  -- Values may only be present when the setting was on. Prevents an accidental
  -- write path from inlining content while claiming it did not.
  CONSTRAINT audit_event_preservation_consistent CHECK (
    evidence_preserved OR (preserved_before IS NULL AND preserved_after IS NULL)
  )
);

CREATE INDEX audit_event_chain_idx ON audit_event (tenant_id, sequence);

ALTER TABLE audit_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_event FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON audit_event
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);


-- Append-only, enforced rather than conventional.
--
-- Revoking UPDATE/DELETE is insufficient: wikern_worker OWNS this table and can
-- grant privileges back to itself. A trigger cannot be bypassed that way.
--
-- LIMITATION, stated rather than implied: a superuser can disable this trigger.
-- That is precisely why AD-18 anchors the chain to an external notary at V1 —
-- in-database enforcement constrains the application, not the operator.
CREATE OR REPLACE FUNCTION audit_event_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION
    'audit_event is append-only (AD-18): % attempted on tenant % sequence %',
    TG_OP, OLD.tenant_id, OLD.sequence
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER audit_event_no_update
  BEFORE UPDATE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_append_only();

CREATE TRIGGER audit_event_no_delete
  BEFORE DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION audit_event_append_only();

-- Defence in depth. The trigger is the guarantee; these are the second lock.
REVOKE UPDATE, DELETE ON audit_event FROM wikern_app, wikern_worker;


-- Monotonic insertion order for the journal.
--
-- Ordering by (occurred_at, id) was not deterministic: several entries written in
-- one transaction share a millisecond, and the UUIDv7 tiebreak is random below
-- that resolution — so entries could chain in a different order than they were
-- written. Gaps here are harmless (a rolled-back transaction consuming a number
-- costs nothing); only the LEDGER's sequence numbers must be gap-free, which is
-- why those are still computed as MAX+1 under a lock rather than from a sequence.
ALTER TABLE outbox ADD COLUMN journal_seq bigserial NOT NULL;

-- The chainer claims unchained audit rows from the outbox. It needs its OWN
-- index: outbox_unpublished_idx is partial on kind = 'event' so that audit rows
-- never pollute the dispatcher's scan, which means it cannot serve this query.
CREATE INDEX outbox_unchained_audit_idx
  ON outbox (tenant_id, journal_seq)
  WHERE published_at IS NULL AND kind = 'audit';
