# STORY-0008: Users, roles, and effective permission sets for action authorization

- **Story ID:** STORY-0008
- **Status:** Draft — blocked on human approval of ADR 0003
- **Track:** C — Architecture/security (ADR 0003)
- **Owner/date:** planning agent — 2026-12-29

## Objective

Introduce tenant-scoped admin-provisioned users, roles, role scope grants, role assignments, and an effective-permission resolution path in `@wikern/identity`, consumed by the existing HTTP contract preHandler and MCP per-call authorizer, with a per-tenant authorization epoch bumped in the same transaction as permission mutations.

## Business context

ADR 0002 stages 1–3 authenticate agent credentials and check credential scopes on both HTTP and MCP. ADR 0002/PRD/README and the permission runbooks still list users, role hierarchies, effective permission sets, and authorization epochs as missing. ADR 0003 proposes a fail-closed action-level role model that preserves existing credential behavior while giving operators a real role/assignment model. Implementation must not start until the ADR and its approval questions are accepted by the maintainer.

## Acceptance criteria

- [ ] ADR 0003 approval questions are answered/recorded before implementation begins.
- [ ] Migration `0015` adds tenant-scoped `app_user`, `role`, `role_scope`, `agent_role`, `user_role`, and `authorization_epoch`, all with `ENABLE` + `FORCE ROW LEVEL SECURITY` and the standard `tenant_isolation` policy (no RLS predicate beyond tenant id).
- [ ] `@wikern/identity` (sole writer) exposes create/list/assign operations for roles and users, validates scopes with the existing scope grammar, bumps the tenant `authorization_epoch` in the same transaction as every permission mutation, and writes an audit event per mutation.
- [ ] Effective decision semantics per ADR 0003: agent with no role assignments uses credential scopes alone (backward compatible); agent with role assignments requires both the union of role scopes and credential scopes to allow the action; a user uses the union of assigned role scopes; empty grants fail closed; wildcards evaluate via `allowsAction` without flattening.
- [ ] Effective resolution returns the principal and `authorizationEpoch`, is computed inside the existing request/call tenant transaction, fails closed on lookup failure, and never falls back to cached/default-allow decisions.
- [ ] HTTP `apps/api/src/auth.ts` and MCP `apps/mcp/src/auth.ts` authorize via the effective permission set instead of raw credential scopes; denied authenticated principals keep `403 forbidden` / MCP `forbidden`; invalid/expired/revoked credentials keep `401`/`unauthenticated`.
- [ ] Worker CLI (`apps/worker/src/identity-cli.ts`) adds `role:create`, `role:assign`, and `user:create` commands using the RLS-respecting pool inside `withTenant`; existing `issue`/`revoke` behavior and scripts remain intact.
- [ ] Dev fallback (`ALLOW_HEADER_TENANT=true` HTTP header / MCP `--tenant`) semantics are unchanged and production still refuses the flag.
- [ ] Unit and integration tests cover role/user CRUD and scope validation, effective decision semantics (legacy, intersection, union, wildcards, empty/fail-closed), epoch bump + audit, HTTP/MCP allow/deny after role or credential changes, cross-tenant isolation, and production refusal of the dev fallback.
- [ ] Docs (README, PRD, ARCHITECTURE, CODE_MAP, TEST_STRATEGY, ADR 0002/0003, runbook reachability labels, `.ai` state/metrics/review) updated honestly; local commit only, no push without explicit approval.

## Scope

- Migration `0015_roles_effective_permissions.sql` (forward-only).
- `packages/identity/src/internal/` role/user/effective-permission modules and public exports.
- `apps/api/src/auth.ts`, `apps/mcp/src/auth.ts` consumption of effective permission sets.
- `apps/worker/src/identity-cli.ts` new admin commands plus `package.json` scripts if added.
- Tests, docs, runbooks, `.ai` state.

## Out of scope

- User login/sessions/password/SSO/OAuth flows, browser sessions, self-service.
- Per-resource ACLs, spaces/collections, classification/confidentiality filters, RLS predicate changes, or widening `UnitOfWork`/`withScope` to require the effective permission set.
- Permission caching/materialized projections, role hierarchy inheritance, role administration API/UI.
- Credential rotation/admin API and removing the gated dev fallback.
- New built-in roles seeded automatically.

## Affected modules and files

- Modules (see `docs/CODE_MAP.md`): `@wikern/identity` (sole writer), `apps/api`, `apps/mcp`, `apps/worker`, migrations, tests.
- Relevant files/interfaces: `packages/identity/src/index.ts`, `packages/identity/src/internal/credentials.ts`, `apps/api/src/auth.ts`, `apps/mcp/src/auth.ts`, `apps/worker/src/identity-cli.ts`, `tests/unit/identity-credentials.test.ts`, `tests/unit/mcp-auth.test.ts`, `tests/integration/auth.test.ts`, `tests/integration/mcp-auth.test.ts`.
- Direct dependencies: `@wikern/shared` (`withTenant`, `UnitOfWork`, audit, config), existing `apps` already depend on `@wikern/identity` (check architecture edges; no new package edge expected).

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: no new cross-package writers; `@wikern/identity` remains sole writer of identity/permission tables; verify `pnpm run check:architecture`.
- Tenant/RLS/append-only/provenance impact: all new tables tenant-scoped with forced RLS matching 0013/0014; no RLS predicate beyond tenant id (AD-5); audit events append-only; epoch bump transactional.
- Config/security/status-honesty constraints: `process.env` only in `packages/shared/src/config.ts`; no secrets in tables/logs; no default-allow; docs must not describe unimplemented session/login/ACL features as present; production refuses `ALLOW_HEADER_TENANT`.
- ADR required? Yes — `docs/adr/0003-users-roles-effective-permissions.md` must be accepted first.

## Implementation steps

1. Obtain maintainer approval on ADR 0003 and its five approval questions; record answers in the ADR/story.
2. Add migration `0015` with tables, FKs, uniqueness, indexes, forced RLS policies; apply locally and verify RLS conformance tests.
3. Implement role/user/assignment/effective-permission functions and public exports in `@wikern/identity` with epoch bump and audit in the same transaction.
4. Wire effective resolution into `apps/api/src/auth.ts` and `apps/mcp/src/auth.ts` without changing error shapes or dev fallback behavior.
5. Extend the worker identity CLI and scripts for `role:create`, `role:assign`, `user:create`.
6. Add unit and integration coverage; update docs/runbooks/state; run targeted checks + `pnpm verify` + Compose-network integration.

## Validation commands

- Targeted unit: `node --test tests/unit/identity-credentials.test.ts tests/unit/mcp-auth.test.ts tests/unit/wiki-api.test.ts`
- `pnpm verify`
- Integration (Compose network): `tests/integration/auth.test.ts`, `tests/integration/mcp-auth.test.ts`, `tests/integration/api-contract.test.ts`, `tests/integration/tenant-isolation.test.ts`
- Migration/RLS checks: apply `0015` to local Postgres; architecture and RLS conformance checks in `pnpm verify`.

## Definition of done

- [ ] Acceptance criteria verified with evidence
- [ ] Tests added/updated, no tests weakened
- [ ] `pnpm verify` passes (and relevant integration tests)
- [ ] `docs/CODE_MAP.md`/ADR/docs/runbooks updated
- [ ] `.ai/CURRENT_TASK.md`, `.ai/STATE.md`, `.ai/METRICS.md`, `.ai/REVIEW.md` updated
- [ ] No secrets/unrelated changes; no push/release without approval

## Risks and dependencies

- Approval gate: implementation must not begin until ADR 0003 is accepted (Track C).
- Transitional semantics (agent with no roles = credential scopes; with roles = intersection) must be clearly documented/tested to avoid surprising operators.
- User creation without a login path can be misread as complete user support; docs must state login/sessions remain planned.
- Full `pnpm test:integration` remains blocked locally by unavailable `minio/mc` image; use Compose-network targeted runs.

## Decisions and validation notes

- 2026-12-29: ADR 0003 drafted as Proposed; STORY-0008 opened as Draft blocked on ADR approval. No application code, migration, or tests changed yet.
