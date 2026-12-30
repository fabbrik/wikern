-- 0013 — agent identities and tenant-bound hashed bearer credentials (ADR 0002).
--
-- Forward-only (NFR-35). Never edit once shipped.
--
-- Authentication resolves an opaque token whose visible prefix carries the
-- tenant id. That lets the request path open `withTenant(tenantId)` before the
-- credential lookup, so these tables keep the standard tenant-scoped RLS
-- policy and wikern_app never needs an unscoped credential table or BYPASSRLS.
--
-- Only the SHA-256 digest of the credential secret is stored. Plaintext is
-- returned once at issuance and never persisted or logged.

CREATE TABLE agent (
  id         uuid        PRIMARY KEY,
  tenant_id  uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  name       text        NOT NULL CHECK (length(btrim(name)) > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX agent_tenant_idx ON agent (tenant_id);

ALTER TABLE agent ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON agent
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE agent_credential (
  id          uuid        PRIMARY KEY,
  tenant_id   uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  agent_id    uuid        NOT NULL REFERENCES agent (id) ON DELETE CASCADE,
  label       text        NOT NULL CHECK (length(btrim(label)) > 0),
  token_hash  text        NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at  timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, token_hash)
);

CREATE INDEX agent_credential_tenant_agent_idx ON agent_credential (tenant_id, agent_id);

ALTER TABLE agent_credential ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_credential FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON agent_credential
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
