-- 0007 — close the delete paths the FR-228 guard cannot see.
--
-- Forward-only (NFR-35). Never edit once shipped.
--
-- ── Why this migration exists ───────────────────────────────────────────────
--
-- Story 1.5 shipped AC3 as `deletable()` plus a CI rule rejecting raw
-- `DELETE FROM audit_event` outside the sanctioned path. That guard is worth
-- having, and it is not enforcement. A regex over source files cannot see
-- TRUNCATE, a statement built by concatenation at runtime, a partition drop, a
-- migration, or an operator at a psql prompt.
--
-- FR-228's claim is that no configuration change can destroy evidence the
-- product is sold on. A guard that binds only well-behaved application code
-- does not support that claim.
--
-- ── What is already covered, and what is not ────────────────────────────────
--
-- 0004 installs `audit_event_no_delete`, which refuses EVERY delete on
-- audit_event unconditionally. A retention predicate on that table would
-- therefore be unreachable code, so this migration does not add one. Two real
-- gaps remain:
--
--   1. TRUNCATE. A FOR EACH ROW trigger does not fire on it — which is exactly
--      why the CI regex missed it too. It needs a statement-level trigger.
--
--   2. record_retention itself is unprotected. Deleting a retention row turns
--      its ledger record into an orphan, and orphans are what `deletable()`
--      reads as "no longer retained". The retention evidence needs the same
--      protection as the evidence it describes.
--
-- The pattern mirrors 0004's append-only trigger deliberately: same mechanism,
-- same failure mode, one thing for a reader to learn rather than two.

-- ── TRUNCATE is a separate statement and needs a separate trigger ───────────
--
-- There is no per-row predicate to apply: TRUNCATE removes everything,
-- including records inside their window, so the only correct answer is to
-- refuse unconditionally.

CREATE OR REPLACE FUNCTION refuse_truncate() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION
    'TRUNCATE is refused on % — records may still be retained (FR-228)', TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END;
$$;

CREATE TRIGGER audit_event_no_truncate
  BEFORE TRUNCATE ON audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_truncate();

CREATE TRIGGER record_retention_no_truncate
  BEFORE TRUNCATE ON record_retention
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_truncate();


-- ── A live retention row may not be deleted ─────────────────────────────────
--
-- Without this, the ledger's protection is one statement away from moot: drop
-- the retention row and the record it protects becomes indistinguishable from
-- one that was never retained.
--
-- Deleting an EXPIRED retention row is permitted — that is what a future
-- expiry job (FR-198, ENT) will need to do, and refusing it would make the
-- table grow without bound.

CREATE OR REPLACE FUNCTION refuse_live_retention_delete() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.retained_until > now() THEN
    RAISE EXCEPTION
      'retention for % % is live until % (FR-228)', OLD.record_type, OLD.record_id, OLD.retained_until
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER record_retention_delete_guard
  BEFORE DELETE ON record_retention
  FOR EACH ROW EXECUTE FUNCTION refuse_live_retention_delete();


-- ── Retention may only ever move up ─────────────────────────────────────────
--
-- `applyTenantRetention()` and `extendRetention()` both use GREATEST, so the
-- application cannot shorten a window. The same reasoning that put a CHECK on
-- tenant_retention applies here: an application-only guard guards only
-- well-behaved code, and FR-230 makes this column the one piece of mutable
-- state in the whole evidence path.

CREATE OR REPLACE FUNCTION refuse_retention_reduction() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.retained_until < OLD.retained_until THEN
    RAISE EXCEPTION
      'retention may only be extended: % -> % (FR-228, FR-230)', OLD.retained_until, NEW.retained_until
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER record_retention_upward_only
  BEFORE UPDATE ON record_retention
  FOR EACH ROW EXECUTE FUNCTION refuse_retention_reduction();
