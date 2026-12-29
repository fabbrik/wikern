-- 0009 — usage metering (FR-156).
--
-- Forward-only (NFR-35). Never edit once shipped.
--
-- ── The meter, not the readings ─────────────────────────────────────────────
--
-- Story 1.9 delivers the interface and the storage counter. Query, retrieval and
-- token counters are emitted through this same table by Stories 5.5 and 7.4,
-- because the subsystems that produce them do not exist yet. Building the shape
-- now means those stories add a call, not a schema.
--
-- ── Why this is NOT in the audit ledger ─────────────────────────────────────
--
-- Usage is operational data: high-volume, aggregatable, and correctable. Audit
-- records are evidence: append-only, hash-chained, retained 400 days. Putting
-- meter readings in the ledger would put millions of non-evidentiary rows behind
-- the retention floor, and a metering correction would be indistinguishable from
-- evidence tampering.
--
-- ── NFR-24 and FR-243 are enforced by the SHAPE ─────────────────────────────
--
-- There is no free-text column. A usage record is (tenant, period, metric,
-- quantity) and nothing else — so customer content cannot appear in one even by
-- mistake, rather than being kept out by a review that someone has to remember.
-- FR-243 says customer content is never used for telemetry; a table with nowhere
-- to put content is the strongest form of that promise.

CREATE TABLE usage_record (
  tenant_id  uuid        NOT NULL,

  -- The UTC day the usage falls in. Daily rather than monthly: a month is
  -- derivable by summing days, and a day is not derivable from a month. Storing
  -- the coarser grain would make "usage for the first week of March"
  -- unanswerable forever.
  period     date        NOT NULL,

  -- A closed set. An open text column would become a place to write anything,
  -- including content.
  metric     text        NOT NULL CHECK (metric IN (
                'storage_bytes',
                'queries',
                'retrievals',
                'tokens_input',
                'tokens_output'
              )),

  -- COUNTERS accumulate within a period (queries, retrievals, tokens).
  -- The GAUGE (storage_bytes) is a point-in-time reading and is replaced.
  -- Which one applies is a property of the metric, resolved in code so the
  -- caller cannot pick the wrong semantics for a metric.
  quantity   bigint      NOT NULL CHECK (quantity >= 0),

  updated_at timestamptz NOT NULL DEFAULT now(),

  PRIMARY KEY (tenant_id, period, metric)
);

-- Supports "usage for this tenant over this range", which is the only query
-- shape FR-156 asks for.
CREATE INDEX usage_record_period_idx ON usage_record (tenant_id, period);

ALTER TABLE usage_record ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_record FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON usage_record
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
