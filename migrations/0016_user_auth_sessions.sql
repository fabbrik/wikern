-- 0016 — user password authentication and opaque sessions (ADR 0004).
--
-- Forward-only (NFR-35). Never edit once shipped.
--
-- Users are admin-provisioned tenant identities. `app_user.email` is optional
-- so existing email-less users stay valid but cannot log in; it is stored in
-- canonical lowercase form and unique per tenant. Password verifiers live in
-- `user_password` as self-describing scrypt hashes. Sessions live in
-- `user_session` and store only the SHA-256 digest of the opaque token secret,
-- matching the agent credential model so RLS stays tenant-only and the request
-- path never needs an unscoped lookup table.

ALTER TABLE app_user
  ADD COLUMN email text;

ALTER TABLE app_user
  ADD CONSTRAINT app_user_email_canonical
  CHECK (
    email IS NULL OR (
      email = lower(btrim(email))
      AND length(email) BETWEEN 3 AND 320
    )
  );

CREATE UNIQUE INDEX app_user_tenant_email_idx
  ON app_user (tenant_id, lower(email))
  WHERE email IS NOT NULL;

CREATE TABLE user_password (
  tenant_id     uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id       uuid        NOT NULL,
  password_hash text        NOT NULL CHECK (length(btrim(password_hash)) > 0),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE user_password ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_password FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON user_password
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE user_session (
  id         uuid        PRIMARY KEY,
  tenant_id  uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id    uuid        NOT NULL,
  token_hash text        NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  UNIQUE (tenant_id, token_hash),
  CONSTRAINT user_session_expiry_after_creation CHECK (expires_at > created_at),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX user_session_tenant_user_idx ON user_session (tenant_id, user_id);

ALTER TABLE user_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_session FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON user_session
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
