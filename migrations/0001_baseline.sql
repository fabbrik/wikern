-- 0001 — baseline.
--
-- Deliberately creates NO tables. Story 1.2 owns the first tenant-scoped table
-- (`organizations`) together with the `tenant_id` + RLS convention that every
-- table thereafter must follow (AD-5).
--
-- Migrations are versioned, forward-only, and reversible only by a compensating
-- migration (NFR-35). Never edit a file that has shipped.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version     text PRIMARY KEY,
  applied_at  timestamptz NOT NULL DEFAULT now()
);
