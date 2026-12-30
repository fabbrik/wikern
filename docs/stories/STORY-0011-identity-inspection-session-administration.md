# STORY-0011: Identity inspection and admin session revocation CLI

- **Story ID:** STORY-0011
- **Status:** Completed
- **Track:** B — Feature
- **Owner/date:** OpenCode agent — 2026-12-30

## Objective

Give operators CLI visibility into tenant agents, agent credentials, and user sessions without direct database access or exposing secrets, and expose the existing admin "revoke all active sessions for a user" identity operation through the worker CLI (for offboarding/compromised sessions without forcing a password change).

## Business context

ADR 0002/0003/0004 implemented agents, hashed credentials, roles/users, local password login, and opaque sessions, with CLI lifecycle commands added in STORY-0008/0009/0010. Operators can issue/revoke credentials only if they retained the credential id, and can revoke user sessions only indirectly by resetting the password. There are no CLI or identity read models to inspect agents, credentials, or sessions, and no direct admin session revocation command. This story closes those operator gaps within the accepted models; it adds no new authorization semantics or HTTP/MCP surface.

## Acceptance criteria

- [x] `@wikern/identity` exposes `listAgents` and `listCredentials` returning tenant-scoped `Agent`/`AgentCredential` metadata ordered deterministically, with no token hashes or plaintext; and `listUserSessions(uow, userId)` validating the user exists in the caller's tenant and returning session metadata (`id`, `userId`, timestamps) with no token hash.
- [x] `revokeUserSessions` remains idempotent (returns count, audits `user.sessions_revoked` only when rows are revoked) and does not bump the authorization epoch or change passwords.
- [x] Worker CLI adds `agent:list --tenant`, `credential:list --tenant`, `user:session:list --tenant --user-id`, and `user:session:revoke --tenant --user-id`; root/worker scripts added; output excludes token hashes/plaintext and passwords.
- [x] Integration tests cover tenant-scoped listing, no-secret output, cross-tenant/missing user denial, CLI session revocation invalidating HTTP access, idempotent repeat returning `revokedSessions: 0`, and audit behavior; existing auth/roles/user-auth suites stay green.
- [x] README/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PRD/PROJECT_CONTEXT/ADR 0002–0004/story/state/metrics/review updated honestly; no migration, dependency, env var, package edge, or security-model change.

## Scope

- Identity read models for agents/credentials/sessions and CLI commands/scripts.
- Integration coverage and docs/state updates.

## Out of scope

- Credential rotation, user/role/credential admin HTTP API or UI, single-session admin revoke (logout audit is user-attributed), role assignment listing, password reset, session refresh/cleanup jobs, OIDC/MFA, and any authorization/RBAC semantic changes.

## Affected modules and files

- Modules (see `docs/CODE_MAP.md`): `@wikern/identity`, worker CLI, root/worker package scripts.
- Relevant files/interfaces: `packages/identity/src/internal/{credentials,user-auth}.ts`, `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts`, `package.json`, `apps/worker/package.json`, `tests/integration/{auth,user-auth}.test.ts`.
- Direct dependencies: existing `@wikern/shared` and identity helpers only.

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: none.
- Tenant/RLS/append-only/provenance impact: reads and session revocation run inside `withTenant`; forced tenant RLS remains the isolation boundary; no changes to append-only records.
- Config/security/status-honesty constraints: no new env vars/dependencies; token hashes, plaintext tokens, and passwords never printed; no HTTP/MCP contract changes.
- ADR required? no; exposes existing identity seams within ADR 0002/0003/0004 without changing decisions.

## Implementation steps

1. Add `listAgents`, `listCredentials`, and `listUserSessions` to identity modules and public exports; use explicit safe column lists and deterministic ordering.
2. Add worker CLI commands and root/worker scripts with metadata-only JSON output.
3. Add integration coverage for listing, isolation, session revoke count/audit, HTTP invalidation, and idempotence.
4. Update docs/story/state and validate with `pnpm verify` plus targeted Compose-network suites.

## Validation commands

- Targeted unit/integration tests: `pnpm verify`; Compose-network `node --test tests/integration/{auth,user-auth,roles}.test.ts`.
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

- Listing credentials/sessions exposes metadata (labels, timestamps, scopes) but never secrets; tests must assert token hash/plaintext never appears in CLI output.
- `revokeUserSessions` already audits as `system`/`user.sessions_revoked` only when count > 0; keep that behavior and do not add single-session admin revocation here because `revokeUserSession` audits as a user logout.
- Docker bind mount fails locally; use the existing temp-copy + Compose-network integration pattern.

## Decisions and validation notes

- 2026-12-30: STORY-0010 pushed as `6c8482e`; proceeding with operator visibility and session revocation within the accepted identity/ADR boundaries.
- 2026-12-30: `listAgents`/`listCredentials` query explicit safe columns ordered by `created_at, id` inside `withTenant` (RLS tenant-only); `listUserSessions` validates user existence in the caller's tenant before returning session metadata. No token hashes/plaintext/passwords are ever returned or logged.
- 2026-12-30: CLI `agent:list`, `credential:list`, `user:session:list`, and `user:session:revoke` (plus root/worker scripts) emit deterministic JSON metadata; revoke-all validates the user exists, uses existing idempotent `revokeUserSessions`, audits `user.sessions_revoked` only when rows are revoked, and never changes passwords or bumps `authorization_epoch`.
- 2026-12-30 validation: `pnpm verify` passed (architecture check, typecheck, 247 unit tests, 0 failures). Compose-network integration `auth` + `user-auth` 12/12 passed (including new listing/session tests); expanded 9-suite targeted run (`user-auth`, `auth`, `roles`, `api-contract`, `wiki-api`, `wiki-loop`, `rate-limit`, `mcp-auth`, `tenant-isolation`) 73/73 passed. Full `pnpm test:integration` not run (existing `minio/mc` and Docker-CLI-in-container limitations). No migration/dependency/edge changes.
