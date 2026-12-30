# STORY-0014: Role deletion CLI

- **Story ID:** STORY-0014
- **Status:** Completed
- **Track:** B — Feature
- **Owner/date:** OpenCode agent — 2026-12-30

## Objective

Let operators delete an unassigned tenant role through `@wikern/identity` and the worker CLI, refusing deletion while any agent or user assignment remains so removal never silently changes principals' effective permissions.

## Business context

ADR 0003/STORY-0008/0010/0012 added role creation, scope updates, assignment, unassignment, and assignment inspection, but roles could not be deleted. Refusing assigned roles keeps the existing explicit-unassignment lifecycle and avoids surprising permission widening when an agent's last role would otherwise be removed implicitly.

## Acceptance criteria

- [x] `@wikern/identity` exposes `deleteRole(uow, roleId): Promise<boolean>` and `RoleInUseError` (`role_in_use`); it validates UUID input, locks the tenant-scoped role with `FOR UPDATE`, returns `false` without epoch/audit when absent or cross-tenant, refuses with assignment counts when agent/user assignments exist (no mutation/epoch/audit), and otherwise removes role scopes and the role with one epoch bump and a `role.deleted` audit event.
- [x] Worker CLI adds `role:delete --tenant <uuid> --role <uuid>` and root/worker scripts; output includes tenant id, role id, `deleted`, and authorization epoch; assigned roles fail non-zero with the counts message.
- [x] Integration tests cover direct refusal/audit/epoch invariants, invalid UUID, cross-tenant non-mutation, CLI refusal, idempotent deletion, audit-once, role name reuse, and deletion after explicit unassignment.
- [x] README/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PRD/PROJECT_CONTEXT/ADR 0003/index/story/state/metrics/review updated honestly; no migration, dependency, env var, package edge, HTTP/MCP surface, or authorization-semantics change.

## Scope

- Identity `deleteRole`/`RoleInUseError`/exports, worker CLI command/scripts, integration tests, docs/state.

## Out of scope

- Role/user/credential admin HTTP API or UI, cascading role deletion while assigned, role rename, user/agent deletion, role hierarchy, bulk operations, or changing epoch/audit semantics.

## Affected modules and files

- Modules: `@wikern/identity`, worker CLI, root/worker scripts.
- Relevant files: `packages/identity/src/internal/roles.ts`, `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts`, `package.json`, `apps/worker/package.json`, `tests/integration/roles.test.ts`.
- Direct dependencies: existing `@wikern/shared` and identity tables only.

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: none.
- Tenant/RLS/append-only/provenance impact: deletes run inside `withTenant` under forced RLS with explicit tenant predicates; role deletion only removes role/role_scope rows after verifying zero assignments; audit/outbox append-only; no page/provenance changes.
- Config/security/status-honesty constraints: no new env vars/dependencies; failure closes on assigned roles before deleting scopes.
- ADR required? no; completes local role lifecycle under accepted ADR 0003.

## Implementation steps

1. Add `RoleInUseError` and `deleteRole` (locked tenant lookup, assignment counts, guarded delete, epoch bump, audit) and export them.
2. Add worker CLI `role:delete` plus root/worker scripts.
3. Extend `tests/integration/roles.test.ts` for direct/CLI/cross-tenant/audit/idempotency cases.
4. Update docs/story/state and validate with `pnpm verify` plus targeted Compose-network suites.

## Validation commands

- `pnpm verify`; Compose-network `node --test tests/integration/roles.test.ts` and expanded targeted suites.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] Docs/code map/ADR/state updated
- [x] No secrets/unrelated changes; no push/release without approval

## Risks and dependencies

- Concurrent assignment vs deletion is serialized by the role-row `FOR UPDATE` lock; whichever commits first determines whether assignment counts are seen before delete.
- Deletion requires explicit unassignment to avoid implicit effective-permission widening for agents whose last role is removed (documented ADR 0003 behavior remains when an operator explicitly unassigns).
- Docker bind mount fails locally; use the temp-copy + Compose-network integration pattern.

## Decisions and validation notes

- 2026-12-30: Implemented `deleteRole` refusing assigned roles via `RoleInUseError` with agent/user assignment counts; absent/cross-tenant roles return false idempotently without epoch/audit; successful delete removes scopes/role, bumps epoch once, audits `role.deleted`. Added CLI `role:delete` and root/worker scripts.
- 2026-12-30 validation: `pnpm verify` passed (architecture check, typecheck, 247 unit tests, 0 failures). Compose-network `roles` 7/7 passed; expanded targeted 9-suite run 76/76 passed. Full `pnpm test:integration` not run (existing `minio/mc` and Docker-CLI-in-container limitations).
