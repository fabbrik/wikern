-- 0008 — a chain fork becomes impossible to write, not merely possible to detect.
--
-- Forward-only (NFR-35). Never edit once shipped.
--
-- ── The gap this closes ─────────────────────────────────────────────────────
--
-- 0004 already carries UNIQUE (tenant_id, sequence), so two writers cannot both
-- claim sequence N. That stops the obvious collision. It does not stop a FORK:
--
--   writer A reads head = (seq 4, hash H4), computes seq 5 with previous = H4
--   writer B reads head = (seq 4, hash H4), computes seq 5 with previous = H4
--   A commits. B retries, now sees seq 5, and writes seq 6 with previous = H4
--
-- Nothing above violates the sequence constraint, and the result is two records
-- descending from H4 — a chain that branches. `verifyChain` does report this as
-- `predecessor-mismatch`, so it is detectable. But detection happens whenever
-- someone thinks to verify, which for an evidence ledger is the wrong moment:
-- the auditor of UJ-4 arrives eleven months later, and "your evidence forked
-- last spring" is not a finding anyone can act on.
--
-- Every link in a hash chain has exactly one successor. That is the definition,
-- so it belongs in the schema rather than in a verification pass.
--
-- ── Why this is the right mechanism ─────────────────────────────────────────
--
-- The chainer serialises with pg_try_advisory_xact_lock, which is correct and
-- sufficient TODAY because it is the only writer (AD-9). The lock is a
-- convention held by one caller; this constraint is a property of the data. A
-- future writer that forgets the lock now gets a unique violation instead of
-- silently branching the evidence.
--
-- Genesis is covered by the same constraint: every tenant's first record uses
-- GENESIS_HASH as its predecessor, so "only one genesis per tenant" is enforced
-- for free.

ALTER TABLE audit_event
  ADD CONSTRAINT audit_event_single_successor UNIQUE (tenant_id, previous_hash);

COMMENT ON CONSTRAINT audit_event_single_successor ON audit_event IS
  'AD-18: each record has exactly one successor. Makes a chain fork a write failure rather than a verification finding.';
