# STORY-0010: Complete local identity administration lifecycle

- **Story ID:** STORY-0010
- **Status:** Completed
- **Track:** B — Feature
- **Owner/date:** OpenCode agent — 2026-12-30

## Objective

Finish the operator CLI lifecycle for existing roles and assignments so an administrator can update role scopes, remove role assignments, and inspect roles/users without direct database access, while preserving the ADR 0003 epoch/audit and fail-closed semantics.

## Business context

STORY-0008 added role creation/assignment and users, and STORY-0009 added login-capable users. Operators can grant access, but cannot update a role's scopes or remove a role assignment through the supported CLI, and have no CLI way to inspect provisioned roles/users. This is a gap within the accepted ADR 0003 model, not a new administration surface.

## Acceptance criteria

- [x] `@wikern/identity` exposes idempotent `removeRoleFromAgent` and `removeRoleFromUser`; removing an existing assignment bumps the tenant authorization epoch and audits `agent_role.unassigned`/`user_role.unassigned`, while repeating the removal returns false without another epoch bump or audit.
- [x] Role removal validates role/agent/user existence in the caller's tenant and remains tenant-isolated by RLS.
- [x] `setRoleScopes` preserves its atomic replace + epoch bump + audit behavior and returns the normalized scope list for CLI output.
- [x] Worker CLI adds `role:set-scopes --tenant --role --scope`, `role:unassign --tenant --role --agent-id | --user-id`, `role:list --tenant`, and `user:list --tenant`; root/worker scripts added; listing output excludes secrets/password hashes.
- [x] Integration tests cover CLI scope updates changing effective permissions on the next HTTP request, CLI role unassignment revoking user access, idempotent repeated unassignment, listing output, and audit events; existing roles/auth/user-auth/MCP behavior stays intact.
- [x] README/CODE_MAP/TEST_STRATEGY/ADR 0003/story/state/metrics/review updated honestly; no migration, dependency, env var, package edge, admin API/UI, or security-model change.

## Scope

- Identity assignment removal operations and `setRoleScopes` return value.
- Worker CLI commands/scripts and integration coverage.
- Documentation/state updates.

## Out of scope

- Role/credential admin HTTP API or UI, role deletion, user deletion/disable, credential rotation, per-resource ACLs, permission caching, OIDC/SSO, and any new role hierarchy/semantics.

## Affected modules and files

- Modules (see `docs/CODE_MAP.md`): `@wikern/identity`, worker CLI, root/worker package scripts.
- Relevant files/interfaces: `packages/identity/src/internal/roles.ts`, `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts`, `package.json`, `apps/worker/package.json`, `tests/integration/roles.test.ts`.
- Direct dependencies: existing `@wikern/shared` audit/epoch helpers only.

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: none.
- Tenant/RLS/append-only/provenance impact: all queries stay inside `withTenant` with tenant-scoped predicates/RLS; no page-version/history changes.
- Config/security/status-honesty constraints: no new env vars or dependencies; passwords/tokens never printed; listing functions return only profile/role fields. No CLI password hashes/tokens output.
- ADR required? no; completes the accepted ADR 0003 local CLI/identity seam. Admin HTTP API/UI remains deferred and would need its own decision.

## Implementation steps

1. Add `removeRoleFromAgent`/`removeRoleFromUser` with idempotent delete/audit/epoch behavior and return normalized scopes from `setRoleScopes`.
2. Add CLI commands and package scripts.
3. Add integration coverage for scope updates, unassignment, idempotence, listing, audit, and HTTP permission propagation.
4. Update docs/story/state and validate with `pnpm verify` plus Compose-network roles/user-auth integration.

## Validation commands

- Targeted unit/integration tests: `node --test tests/integration/roles.test.ts` (Compose network); `pnpm verify`.
- Integration (`pnpm test:integration` with Compose) if DB/API/MCP behavior changes: full suite blocked by environment; run targeted Compose-network `roles`, `user-auth`, `auth`, `mcp-auth`.
- Other checks/demo smoke: `pnpm check:architecture`, `pnpm typecheck` via `pnpm verify`.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] `docs/CODE_MAP.md`/ADR/docs updated if structure/decisions changed
- [x] `.ai/CURRENT_TASK.md`, `.ai/STATE.md`, `.ai/METRICS.md` updated
- [x] No secrets/unrelated changes; no push/release without approval

## Risks and dependencies

- Role-scope replacement always bumps epoch/audits today even for identical scope sets; preserve that existing contract rather than changing semantics in this story.
- Removing an agent's last role returns it to credential-scope-only behavior by ADR 0003; tests should cover user revocation explicitly and preserve current agent semantics.
- Docker bind mount of repository fails locally; use the existing temp-copy + Compose-network pattern for integration runs.

## Decisions and validation notes

- 2026-12-30: STORY-0009 pushed as `d38f5da`; proceeding with the smallest approved-model administration gap before proposing a separate admin API decision.
- 2026-12-30: `removeRoleFromAgent`/`removeRoleFromUser` validate role/agent/user existence, delete with explicit tenant predicates inside `withTenant`, bump the epoch and audit only when a row was removed, and return `false` on repeated removal without another mutation/audit. `setRoleScopes` returns the normalized deduped scope list.
- 2026-12-30: CLI adds `role:set-scopes`, `role:unassign`, `role:list`, and `user:list` (plus root/worker scripts). Listings include the tenant authorization epoch and exclude passwords/password hashes/tokens.
- 2026-12-30 validation: `pnpm verify` passed (architecture check, typecheck, 247 unit tests, 0 failures). Compose-network integration on `wikern_default`: `roles` + `auth` + `user-auth` + `mcp-auth` 21/21 passed; full targeted 9-suite run (`user-auth`, `auth`, `roles`, `api-contract`, `wiki-api`, `wiki-loop`, `rate-limit`, `mcp-auth`, `tenant-isolation`) 71/71 passed. Full `pnpm test:integration` not run (existing `minio/mc` and Docker-CLI-in-container environment limitations). No migration or dependency changes.
