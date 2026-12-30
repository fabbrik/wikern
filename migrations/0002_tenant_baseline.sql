-- 0002 — tenant isolation baseline.
--
-- AD-5: a SINGLE tenant_id RLS policy enforces tenant isolation. No page-level
-- restriction, classification, confidentiality or ABAC predicate belongs in the
-- database — those live in the Permission Service (AD-4) and arrive in Epic 3.
-- Adding them here is the RLS-complexity explosion AD-5 exists to prevent, and
-- it would place authorization logic where the effective-permission-set model
-- cannot see it.
--
-- Forward-only (NFR-35). Never edit this file once it has shipped; correct it
-- with a compensating migration.

CREATE TABLE organizations (
  id         uuid        PRIMARY KEY,
  -- The organization IS the tenant boundary (FR-22), so tenant_id equals id here.
  -- This LOOKS redundant and it is NOT: the architecture's convention is tenant_id
  -- on every table from the first migration, and a uniform column is what lets the
  -- RLS policy, the CI conformance check, and every future table be mechanical
  -- rather than case-by-case. Do not "clean this up".
  tenant_id  uuid        NOT NULL,
  name       text        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  -- Specific to THIS table, not a general convention: the organization IS the
  -- tenant boundary, so a row where these differ is nonsense — and worse, it
  -- would be invisible to its own tenant under the policy below. Other tables
  -- carry a tenant_id that legitimately points elsewhere and must NOT copy this.
  CONSTRAINT organizations_is_its_own_tenant CHECK (tenant_id = id)
);

-- Leading tenant_id: every policy-filtered query starts with this predicate, so
-- the index makes RLS overhead noise rather than a sequential scan.
CREATE INDEX organizations_tenant_id_idx ON organizations (tenant_id, created_at DESC);

ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;

-- ENABLE alone does NOT apply to the table OWNER. Migrations run as wikern_worker,
-- so wikern_worker owns every table — without FORCE, ownership itself would be a
-- bypass route. With FORCE, the ONLY bypass in the system is the explicit
-- BYPASSRLS attribute on wikern_worker, never an incidental consequence of who
-- happened to create the table. Roles holding BYPASSRLS still bypass, which is
-- the intended and single controlled mechanism.
ALTER TABLE organizations FORCE ROW LEVEL SECURITY;

-- Three details, each preventing a distinct failure:
--
--   current_setting(..., true)  -> returns NULL instead of raising when unset, so
--                                  an unset context yields no rows (fails closed).
--   NULLIF(..., '')             -> an empty-string GUC would raise
--                                  "invalid input syntax for type uuid". A raised
--                                  error is DISTINGUISHABLE from an empty result,
--                                  which would violate the indistinguishability
--                                  requirement this story exists to satisfy.
--   WITH CHECK as well as USING -> without it a caller could INSERT a row for
--                                  another tenant despite being unable to read one.
CREATE POLICY tenant_isolation ON organizations
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
