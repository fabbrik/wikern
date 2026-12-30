# Current Task

- **Task ID:** 2026-12-29-story-0008-roles-effective-permissions
- **Title:** Implement users, roles, and effective permission sets (ADR 0003 / STORY-0008)
- **Status:** Completed — implemented, validated, and locally committed on `main` (not pushed; do not push without approval)
- **Track:** C — Architecture/security
- **Workflow:** `.ai/workflows/ARCHITECTURE.md`
- **Story:** `docs/stories/STORY-0008-users-roles-effective-permissions.md` (Completed)
- **ADR:** `docs/adr/0003-users-roles-effective-permissions.md` (Accepted + implemented evidence)
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/ARCHITECTURE.md`, ADR 0002/0003, `docs/PRD.md`, `docs/runbooks/permission-*`), L2 (`packages/identity/*`, `packages/shared/src/repository.ts`, `apps/{api,mcp,worker}/src/*`, `migrations/0013`–`0015`, tests).

## Objective

Implement tenant-scoped admin-provisioned users, roles, role scope grants, role assignments, effective permission resolution, and a per-tenant authorization epoch consumed by HTTP and MCP authorization, with CLI provisioning, tests, and honest docs.

## Delivered

- `migrations/0015_roles_effective_permissions.sql`: `app_user`, `role`, `role_scope`, `agent_role`, `user_role`, `authorization_epoch` with forced tenant RLS/policies, composite tenant FKs, and `agent` unique `(tenant_id, id)`; applied locally (15/15).
- `packages/identity/src/internal/{validation,scopes,authorization,roles,permissions}.ts` and `src/index.ts`: scope validation/matching, role/user/assignment CRUD, epoch bump/read, effective permission resolution (`allows(action)`, `authorizationEpoch`), epoch bump + audit on permission mutations.
- `apps/api/src/auth.ts`, `apps/mcp/src/auth.ts`: authorization via effective permission sets; preserved 401/403 and MCP unauthenticated/forbidden behavior, dev fallback, and per-call re-resolution.
- `apps/worker/src/identity-cli.ts` + root/worker scripts: `role:create`, `role:assign`, `user:create` alongside existing `issue`/`revoke`.
- Tests: `tests/unit/identity-permissions.test.ts`, `tests/unit/mcp-auth.test.ts` updates, `tests/integration/roles.test.ts`, `tests/integration/mcp-auth.test.ts` role/cap tests.
- Docs/state updated: README, PRD, ARCHITECTURE, CODE_MAP, TEST_STRATEGY, PROJECT_CONTEXT, ADR 0002/0003 + ADR index, permission runbooks/index, STORY-0008, `.ai/*`.

## Validation

- `pnpm verify` passed: architecture check, typecheck, **239 unit tests passed (0 failed)**.
- Migration 0015 applied to local Postgres (15/15); architecture check reports 25 tenant tables forced-RLS/policied.
- Compose-network targeted integration: `auth` + `roles` + `mcp-auth` + `api-contract` + `wiki-loop` + `mcp-official-client` + `tenant-isolation` + `health` + `rate-limit` — **80 passed, 0 failed**.
- Full `pnpm test:integration` remains blocked by unavailable `minio/mc` image and `local-environment` needing Docker CLI in the test container; recorded as environment limitation.

## Remaining work / next action

- Already committed locally on `main`; do not push without explicit approval.
- Keep API/MCP private until full identity lands. Future work remains separately scoped: user login/sessions/OIDC, per-resource ACLs/spaces/collections, role hierarchy inheritance, role admin API/UI, permission caching/projection fencing, `UnitOfWork` widening, credential rotation/admin API, removing gated dev fallback.
