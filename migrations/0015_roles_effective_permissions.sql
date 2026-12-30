-- 0015 — users, roles, assignments, and tenant authorization epoch (ADR 0003).
--
-- Forward-only (NFR-35). Never edit once shipped.
--
-- Users, roles, role scope grants, and role assignments are tenant-scoped and
-- covered by the same standard tenant_isolation policy as the rest of the
-- schema. Authorization logic stays in the application (AD-4/AD-5); RLS only
-- enforces tenant isolation.
--
-- authorization_epoch is one row per tenant. Identity bumps it in the same
-- transaction as every permission-affecting mutation so cached/projected
-- authorization decisions can later be fenced by version.
--
-- Existing tenants and agents have no role assignments: their effective
-- permissions remain their credential scopes (ADR 0003 backward compatibility).

-- Enable composite (tenant_id, id) foreign keys for assignments.
ALTER TABLE agent ADD CONSTRAINT agent_tenant_id_id_key UNIQUE (tenant_id, id);

CREATE TABLE app_user (
  id         uuid        PRIMARY KEY,
  tenant_id  uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  name       text        NOT NULL CHECK (length(btrim(name)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);

CREATE INDEX app_user_tenant_idx ON app_user (tenant_id);

ALTER TABLE app_user ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_user FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON app_user
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE role (
  id         uuid        PRIMARY KEY,
  tenant_id  uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  name       text        NOT NULL CHECK (length(btrim(name)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE INDEX role_tenant_idx ON role (tenant_id);

ALTER TABLE role ENABLE ROW LEVEL SECURITY;
ALTER TABLE role FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON role
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE role_scope (
  tenant_id  uuid NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  role_id    uuid NOT NULL,
  scope      text NOT NULL CHECK (length(btrim(scope)) > 0),
  PRIMARY KEY (tenant_id, role_id, scope),
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id) ON DELETE CASCADE
);

ALTER TABLE role_scope ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_scope FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON role_scope
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE agent_role (
  tenant_id   uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  agent_id    uuid        NOT NULL,
  role_id     uuid        NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  assigned_by text        NOT NULL DEFAULT 'system' CHECK (length(btrim(assigned_by)) > 0),
  PRIMARY KEY (tenant_id, agent_id, role_id),
  FOREIGN KEY (tenant_id, agent_id) REFERENCES agent (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX agent_role_tenant_role_idx ON agent_role (tenant_id, role_id);

ALTER TABLE agent_role ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_role FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON agent_role
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE user_role (
  tenant_id   uuid        NOT NULL REFERENCES organizations (id) ON DELETE CASCADE,
  user_id     uuid        NOT NULL,
  role_id     uuid        NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  assigned_by text        NOT NULL DEFAULT 'system' CHECK (length(btrim(assigned_by)) > 0),
  PRIMARY KEY (tenant_id, user_id, role_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES app_user (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX user_role_tenant_role_idx ON user_role (tenant_id, role_id);

ALTER TABLE user_role ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_role FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON user_role
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

CREATE TABLE authorization_epoch (
  tenant_id  uuid        PRIMARY KEY REFERENCES organizations (id) ON DELETE CASCADE,
  epoch      bigint      NOT NULL DEFAULT 0 CHECK (epoch >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE authorization_epoch ENABLE ROW LEVEL SECURITY;
ALTER TABLE authorization_epoch FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON authorization_epoch
  FOR ALL
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
