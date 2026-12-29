-- AD-6: the RLS-bypassing credential must be unreachable from request paths.
--
-- waiqi_app    — request path (api, web). Subject to RLS. This is the role that
--                every user-facing query runs as.
-- waiqi_worker — background workers only. BYPASSRLS, because projection rebuilds
--                and the outbox dispatcher operate across tenants by design.
--
-- Story 1.2 adds the startup assertion that proves the request-path pool cannot
-- bypass RLS, and creates the first tenant-scoped table. This file only
-- establishes that the two roles are genuinely distinct from the first boot.

CREATE ROLE waiqi_app WITH LOGIN PASSWORD 'waiqi_dev_only' NOBYPASSRLS;
CREATE ROLE waiqi_worker WITH LOGIN PASSWORD 'waiqi_dev_only' BYPASSRLS;

GRANT CONNECT ON DATABASE waiqi TO waiqi_app, waiqi_worker;
GRANT USAGE ON SCHEMA public TO waiqi_app, waiqi_worker;

-- PostgreSQL 15+ no longer grants CREATE on schema public to PUBLIC.
-- Only the worker may create objects, because only the worker runs migrations.
-- The request-path role deliberately CANNOT create tables, functions or types —
-- a request path has no legitimate reason to alter the schema.
GRANT CREATE ON SCHEMA public TO waiqi_worker;

-- CREATE on the DATABASE is a separate privilege from CREATE on a schema, and it
-- is what allows creating new schemas. pg-boss owns and migrates its own `pgboss`
-- schema at startup, so the worker needs this. waiqi_app deliberately does not:
-- the request path creates neither objects nor schemas.
GRANT CREATE ON DATABASE waiqi TO waiqi_worker;

-- Future tables are readable/writable by both roles; RLS (Story 1.2) is what
-- constrains waiqi_app, not table grants.
--
-- CRITICAL: ALTER DEFAULT PRIVILEGES without FOR ROLE applies ONLY to objects
-- created by the role executing it. This script runs as waiqi_owner, but
-- migrations run as waiqi_worker — so without the FOR ROLE clause below, every
-- table a migration creates would be owned by waiqi_worker with no grants at
-- all for waiqi_app, and the request path could read nothing.
--
-- Both variants are declared: waiqi_owner for anything created out-of-band,
-- waiqi_worker for everything migrations create (which is nearly everything).

ALTER DEFAULT PRIVILEGES FOR ROLE waiqi_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO waiqi_app, waiqi_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE waiqi_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO waiqi_app, waiqi_worker;

ALTER DEFAULT PRIVILEGES FOR ROLE waiqi_worker IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO waiqi_app;
ALTER DEFAULT PRIVILEGES FOR ROLE waiqi_worker IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO waiqi_app;
