-- AD-6: the RLS-bypassing credential must be unreachable from request paths.
--
-- wikern_app    — request path (api, web). Subject to RLS. This is the role that
--                every user-facing query runs as.
-- wikern_worker — background workers only. BYPASSRLS, because projection rebuilds
--                and the outbox dispatcher operate across tenants by design.
--
-- Story 1.2 adds the startup assertion that proves the request-path pool cannot
-- bypass RLS, and creates the first tenant-scoped table. This file only
-- establishes that the two roles are genuinely distinct from the first boot.

CREATE ROLE wikern_app WITH LOGIN PASSWORD 'wikern_dev_only' NOBYPASSRLS;
CREATE ROLE wikern_worker WITH LOGIN PASSWORD 'wikern_dev_only' BYPASSRLS;

GRANT CONNECT ON DATABASE wikern TO wikern_app, wikern_worker;
GRANT USAGE ON SCHEMA public TO wikern_app, wikern_worker;

-- PostgreSQL 15+ no longer grants CREATE on schema public to PUBLIC.
-- Only the worker may create objects, because only the worker runs migrations.
-- The request-path role deliberately CANNOT create tables, functions or types —
-- a request path has no legitimate reason to alter the schema.
GRANT CREATE ON SCHEMA public TO wikern_worker;

-- CREATE on the DATABASE is a separate privilege from CREATE on a schema, and it
-- is what allows creating new schemas. pg-boss owns and migrates its own `pgboss`
-- schema at startup, so the worker needs this. wikern_app deliberately does not:
-- the request path creates neither objects nor schemas.
GRANT CREATE ON DATABASE wikern TO wikern_worker;

-- Future tables are readable/writable by both roles; RLS (Story 1.2) is what
-- constrains wikern_app, not table grants.
--
-- CRITICAL: ALTER DEFAULT PRIVILEGES without FOR ROLE applies ONLY to objects
-- created by the role executing it. This script runs as wikern_owner, but
-- migrations run as wikern_worker — so without the FOR ROLE clause below, every
-- table a migration creates would be owned by wikern_worker with no grants at
-- all for wikern_app, and the request path could read nothing.
--
-- Both variants are declared: wikern_owner for anything created out-of-band,
-- wikern_worker for everything migrations create (which is nearly everything).

ALTER DEFAULT PRIVILEGES FOR ROLE wikern_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO wikern_app, wikern_worker;
ALTER DEFAULT PRIVILEGES FOR ROLE wikern_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO wikern_app, wikern_worker;

ALTER DEFAULT PRIVILEGES FOR ROLE wikern_worker IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO wikern_app;
ALTER DEFAULT PRIVILEGES FOR ROLE wikern_worker IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO wikern_app;
