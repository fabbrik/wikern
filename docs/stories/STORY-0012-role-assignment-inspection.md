# STORY-0012: Role assignment inspection CLI

- **Story ID:** STORY-0012
- **Status:** Completed
- **Track:** B — Feature
- **Owner/date:** OpenCode agent — 2026-12-30

## Objective

Make tenant role assignments visible to operators through the identity package and worker CLI so they can audit which roles are granted to which agents/users without direct database queries, while preserving ADR 0003 tenant/RLS and audit semantics.

## Business context

STORY-0008/0010 added role creation, scope updates, assignment, unassignment, and role/user listing; STORY-0011 added agent/credential/session inspection. Operators can still assign/unassign roles but cannot list assignments, so they must query the database to verify who holds which role. This is a read-only CLI gap within the accepted ADR 0003 model.

## Acceptance criteria

- [x] `@wikern/identity` exposes `listRoleAssignments` returning tenant-scoped assignments for both agents and users, including `roleId`, `roleName`, `principalType`, `principalId`, `assignedAt`, and `assignedBy`, ordered deterministically; RLS remains tenant-only and no secret fields are read/returned.
- [x] Worker CLI adds `role:assignment:list --tenant <uuid>` and root/worker scripts; JSON output lists assignments with role names and principal ids/timestamps.
- [x] Integration tests cover direct package listing, agent and user assignments, assignment removal reflected in listing, CLI JSON output, and cross-tenant isolation.
- [x] README/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PRD/PROJECT_CONTEXT/ADR 0003/story/state/metrics/review updated honestly; no migration, dependency, env var, package edge, HTTP/MCP surface, or authorization-semantics change.

## Scope

- Identity read model for role assignments and worker CLI listing command/scripts.
- Integration coverage and docs/state updates.

## Out of scope

- Role/user administration HTTP API or UI, role deletion, principal renaming, role hierarchy inheritance, bulk edits, credential rotation, and any changes to assignment/epoch/audit semantics.

## Affected modules and files

- Modules (see `docs/CODE_MAP.md`): `@wikern/identity`, worker CLI, root/worker package scripts.
- Relevant files/interfaces: `packages/identity/src/internal/roles.ts`, `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts`, `package.json`, `apps/worker/package.json`, `tests/integration/roles.test.ts`.
- Direct dependencies: existing `@wikern/shared` and identity tables only.

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: none.
- Tenant/RLS/append-only/provenance impact: read occurs inside `withTenant`; joins include tenant predicates and RLS enforces tenant-only isolation; no append-only or provenance writes.
- Config/security/status-honesty constraints: no new env vars/dependencies; output contains ids, names, timestamps, and `assignedBy` only; no credentials/passwords/tokens.
- ADR required? no; completes read visibility for the accepted ADR 0003 assignment model.

## Implementation steps

1. Add `listRoleAssignments` with joined role names for agent and user assignment tables and deterministic ordering; export public types/function.
2. Add worker CLI `role:assignment:list` command and root/worker scripts.
3. Add integration tests in `tests/integration/roles.test.ts` for direct/CLI listing, removal, and tenant isolation.
4. Update docs/story/state and validate with `pnpm verify` plus targeted Compose-network suites.

## Validation commands

- Targeted unit/integration tests: `pnpm verify`; Compose-network `node --test tests/integration/{roles,auth,user-auth}.test.ts`.
- Integration (`pnpm test:integration` with Compose) if DB/API/MCP behavior changes: targeted suites; full suite blocked by environment.
- Other checks/demo smoke: architecture check and typecheck via `pnpm verify`.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] `docs/CODE_MAP.md`/ADR/docs updated if structure/decisions changed
- [x] `.ai/CURRENT_TASK.md`, `.ai/STATE.md`, `.ai/METRICS.md` updated
- [x] No secrets/unrelated changes; no push/release without approval

## Risks and dependencies

- Assignments join two tables (`agent_role`, `user_role`) plus `role`; both queries stay under forced tenant RLS and include explicit tenant joins to avoid cross-tenant role names.
- Agent vs user principal ids can theoretically share a UUID; `principalType` disambiguates and ordering includes it.
- Docker bind mount fails locally; use the existing temp-copy + Compose-network integration pattern.

## Decisions and validation notes

- 2026-12-30: STORY-0011 pushed as `5a21f1b`; proceeding with read-only assignment visibility within ADR 0003.
- 2026-12-30: `listRoleAssignments` joins both assignment tables to `role` with explicit tenant equality in the join and inside `withTenant` (RLS tenant-only), maps rows to `RoleAssignmentListing` including `roleName`, and sorts deterministically by assigned time, role id, principal type, and principal id.
- 2026-12-30: CLI `role:assignment:list --tenant` outputs tenant id, authorization epoch, and assignment fields (role id/name, principal type/id, assignedAt/assignedBy) with no secrets; root/worker scripts added.
- 2026-12-30 validation: `pnpm verify` passed (architecture check, typecheck, 247 unit tests, 0 failures). Compose-network integration `roles` 6/6 passed; expanded targeted 9-suite run (`user-auth`, `auth`, `roles`, `api-contract`, `wiki-api`, `wiki-loop`, `rate-limit`, `mcp-auth`, `tenant-isolation`) 74/74 passed. Full `pnpm test:integration` not run (existing `minio/mc` and Docker-CLI-in-container limitations). No migration/dependency/edge changes.
