-- 0003 — transactional outbox (AD-25) and consumer idempotency ledger.
--
-- The state change, its domain event and its audit entry commit in ONE
-- transaction by writing here. A separate dispatcher publishes afterwards,
-- at-least-once, with consumers idempotent per event_id.
--
-- Forward-only (NFR-35). Never edit once shipped.

CREATE TABLE outbox (
  id                uuid        PRIMARY KEY,
  -- Idempotency key for PRODUCERS: a retried emit inserts nothing the second time.
  event_id          uuid        NOT NULL UNIQUE,
  -- 'event' rows are published to consumers; 'audit' rows are the append-only
  -- ledger (Story 1.4), which rides this same transaction so that an unaudited
  -- write is structurally impossible.
  kind              text        NOT NULL CHECK (kind IN ('event', 'audit')),
  type              text        NOT NULL,
  version           integer     NOT NULL,
  tenant_id         uuid        NOT NULL,
  aggregate_id      uuid        NOT NULL,
  aggregate_version bigint      NOT NULL CHECK (aggregate_version >= 1),
  occurred_at       timestamptz NOT NULL,
  -- Thin by contract (AD-21): identifiers and scalars only. Enforced in emit().
  payload           jsonb       NOT NULL,

  published_at      timestamptz,
  attempts          integer     NOT NULL DEFAULT 0,
  last_error        text
);

-- Ordering within an aggregate is the property AD-24 depends on, so the index
-- that drives the dispatcher sorts by it. Partial: published rows are dead weight
-- for claiming and the outbox is append-heavy.
-- `kind = 'event'` is part of the predicate deliberately: the dispatcher only
-- ever publishes events, so audit rows would otherwise remain "unpublished"
-- forever and the index would grow without bound alongside the ledger — degrading
-- exactly the scan the dispatcher runs continuously.
CREATE INDEX outbox_unpublished_idx
  ON outbox (aggregate_id, aggregate_version, id)
  WHERE published_at IS NULL AND kind = 'event';

ALTER TABLE outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox FORCE ROW LEVEL SECURITY;

-- Not a formality: outbox rows carry tenant_id, and a request-path read of
-- another tenant's outbox would leak which aggregates changed and when. The
-- dispatcher runs as wikern_worker (BYPASSRLS) and sees every tenant, which is
-- what a dispatcher must do.
CREATE POLICY tenant_isolation ON outbox
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);


-- Idempotency ledger for CONSUMERS. At-least-once delivery means a consumer will
-- see the same event twice; this makes the second delivery a no-op rather than a
-- duplicated side effect (NFR-11).
CREATE TABLE outbox_consumption (
  event_id    uuid        NOT NULL,
  consumer    text        NOT NULL,
  tenant_id   uuid        NOT NULL,
  consumed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, consumer)
);

ALTER TABLE outbox_consumption ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbox_consumption FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON outbox_consumption
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
