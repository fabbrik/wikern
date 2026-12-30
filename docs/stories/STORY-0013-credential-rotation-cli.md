# STORY-0013: Credential rotation CLI

- **Story ID:** STORY-0013
- **Status:** Completed
- **Track:** B — Feature
- **Owner/date:** OpenCode agent — 2026-12-30

## Objective

Let operators rotate an active agent credential through `@wikern/identity` and the worker CLI by atomically revoking the old credential and issuing a replacement token with explicit label, scopes, and optional expiry for the same agent.

## Business context

Agent credentials are stored only as SHA-256 digests and can be issued, listed, and revoked via CLI (ADR 0002, STORY-0005/0006/0011). Operators needing routine secret replacement had no single operation that issues a replacement and revokes the previous token without leaving both active or risking partial state. Rotation stays within the accepted hashed-credential model and does not add a new authentication mechanism, schema, or admin HTTP API.

## Acceptance criteria

- [x] `@wikern/identity` exposes `rotateCredential(uow, credentialId, { label, scopes, expiresAt? })` returning the revoked previous credential and the newly issued credential/token; it locks the target within the tenant transaction before validation/mutation, rejects unknown/cross-tenant credentials (`CredentialNotFoundError`), rejects already-revoked credentials (`CredentialNotActiveError`) without issuing anything, and applies existing issue/revoke validation, audit entries, and epoch bump semantics.
- [x] Rotation runs in one `withTenant` transaction: a failure rolls back both the replacement issuance and old revocation; the old token stops authenticating immediately and the new token authenticates with its new scopes/metadata.
- [x] Worker CLI adds `credential:rotate --tenant <uuid> --credential <uuid> --label <label> --scope <scopes> [--expires-at <iso>]` and root/worker scripts; JSON output includes agent id, previous credential id/revocation timestamp, new credential metadata, authorization epoch, and the new plaintext token once (never the old token or hashes).
- [x] Integration tests cover direct package rotation, token/scope/expiry replacement, epoch and audit behavior, rejected revoked/cross-tenant/invalid inputs, CLI rotation output, HTTP acceptance/denial, listing state, no token leakage, and re-rotation rejection.
- [x] README/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PRD/PROJECT_CONTEXT/ADR index and ADR 0002/0004/story/state/metrics/review updated honestly; no migration, dependency, env var, package edge, HTTP/MCP surface, or authorization-semantics change.

## Scope

- Identity package rotation operation/error/export and worker CLI command/scripts.
- Integration coverage and docs/state updates.

## Out of scope

- Credential/user/role administration HTTP API or UI, MCP changes, user session refresh/cleanup, credential rotation schedules/notifications, or changing token hashing/epoch/audit semantics.

## Affected modules and files

- Modules (see `docs/CODE_MAP.md`): `@wikern/identity`, worker CLI, root/worker package scripts.
- Relevant files/interfaces: `packages/identity/src/internal/credentials.ts`, `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts`, `package.json`, `apps/worker/package.json`, `tests/integration/auth.test.ts`.
- Direct dependencies: existing `@wikern/shared` and identity tables only.

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: none.
- Tenant/RLS/append-only/provenance impact: rotation runs inside `withTenant` under forced RLS; target lookup includes explicit tenant predicate and `FOR UPDATE`; existing issue/revoke append records via audit outbox; no append-only or provenance table changes.
- Config/security/status-honesty constraints: no new env vars/dependencies; old token plaintext is never printed; new token plaintext printed once like `identity:issue`; hashes/tokens never logged or listed.
- ADR required? no; completes credential lifecycle under accepted ADR 0002.

## Implementation steps

1. Add `CredentialNotActiveError`, rotation input/result types, and `rotateCredential` composing existing issue/revoke logic inside the caller's transaction; export public APIs.
2. Add `credential:rotate` worker CLI command and root/worker scripts.
3. Extend `tests/integration/auth.test.ts` with direct/CLI/HTTP rotation, isolation, validation, and audit/no-secret checks.
4. Update docs/story/state and validate with `pnpm verify` plus targeted Compose-network suites.

## Validation commands

- Targeted unit/integration tests: `pnpm verify`; Compose-network `node --test tests/integration/{auth,user-auth,roles}.test.ts`.
- Integration (`pnpm test:integration` with Compose) if DB/API/MCP behavior changes: targeted expanded suites; full suite blocked by environment.
- Other checks/demo smoke: architecture check and typecheck via `pnpm verify`.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] `docs/CODE_MAP.md`/ADR/docs updated if structure/decisions changed
- [x] `.ai/CURRENT_TASK.md`, `.ai/STATE.md`, `.ai/METRICS.md` updated
- [x] No secrets/unrelated changes; no push/release without approval

## Risks and dependencies

- Concurrent rotations: target row is locked with `FOR UPDATE` before issuance, so a second concurrent rotation sees the committed revoked timestamp and fails without issuing a replacement.
- Rotation composes issue then revoke in one transaction, preserving existing audit actions (`credential.issued`, `credential.revoked`) and two monotonic epoch increments; failure rolls both back.
- Already-revoked credentials fail closed rather than silently minting another token; expired-but-unrevoked credentials can still be rotated to replace them.
- Docker bind mount fails locally; use the existing temp-copy + Compose-network integration pattern.

## Decisions and validation notes

- 2026-12-30: Implemented `rotateCredential` in `@wikern/identity` using tenant-scoped `SELECT ... FOR UPDATE`, `CredentialNotActiveError` for revoked targets, and existing `issueCredential`/`revokeCredential` for replacement/revocation, audit, and epoch behavior. CLI adds `credential:rotate` and root/worker scripts; no schema, dependency, env, edge, or HTTP/MCP changes.
- 2026-12-30 validation: `pnpm verify` passed (architecture check, typecheck, 247 unit tests, 0 failures). Compose-network integration `auth` 6/6 passed; expanded targeted 9-suite run (`user-auth`, `auth`, `roles`, `api-contract`, `wiki-api`, `wiki-loop`, `rate-limit`, `mcp-auth`, `tenant-isolation`) 75/75 passed. Full `pnpm test:integration` not run (existing `minio/mc` and Docker-CLI-in-container limitations).
