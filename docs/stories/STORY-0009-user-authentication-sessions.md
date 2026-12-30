# STORY-0009: User password authentication and tenant-scoped sessions

- **Story ID:** STORY-0009
- **Status:** Completed — implemented and validated 2026-12-30 after ADR 0004 approval with all five recommended defaults
- **Track:** C — Architecture/security (ADR 0004)
- **Owner/date:** planning agent — 2026-12-30

## Objective

Let admin-provisioned `app_user` records authenticate to the HTTP API with tenant-scoped email/password credentials and revocable opaque bearer sessions that resolve the existing user effective permission set (role union), without weakening tenant isolation, exposing existence oracles, or changing MCP/agent behavior.

## Business context

ADR 0002/0003 built agent authentication and the user/role/effective-permission model, but `app_user` records cannot log in: README/PRD/ARCHITECTURE and ADR 0003 explicitly list user login/sessions as missing and keep the API/MCP private until full identity lands. ADR 0004 proposes local password authentication, hashed opaque sessions, login/logout contracts, and CLI provisioning while deferring OIDC/SSO, cookies/browser UI, admin APIs, and per-resource ACLs.

## Acceptance criteria

- [x] ADR 0004 approval questions are answered/recorded before implementation begins.
- [x] Migration `0016` adds nullable normalized `email` on `app_user` with a per-tenant case-insensitive partial unique index, plus `user_password` and `user_session` tables with composite tenant FKs, indexes, checks, `ENABLE` + `FORCE ROW LEVEL SECURITY`, and the standard tenant-only `tenant_isolation` policy (no RLS predicate beyond tenant id); migration is forward-only.
- [x] `@wikern/identity` (sole writer) exposes email validation/normalization and `UserEmailConflictError`, `setUserPassword`/password verification using Node `crypto.scrypt` with encoded parameters/salt and `timingSafeEqual`, `createUserSession`, `authenticateUserSession`, `revokeUserSession`, `revokeUserSessions`, session token `format`/`parse` helpers (`wikern_usr_v1_<tenant-uuid>_<secret>`), and necessary errors; only SHA-256 session digests are stored; unknown tenant/email/no-password/wrong-password follow a uniform dummy-verify failure path.
- [x] Password set/change upserts the verifier, revokes all active sessions for that user in the same transaction, and writes audit events without password/hash/token leakage; user creation accepts optional validated email and audits; session creation/login-success and logout are audited; existing idempotent/no-epoch-bump semantics are preserved (session creation/revocation does not bump `authorization_epoch`).
- [x] Worker CLI preserves `identity:user:create --tenant --name`, optionally supports `--email` + `--password-stdin` together for login-capable users, and adds `identity:user:set-password --tenant --user-id --password-stdin`; passwords are read from stdin, never argv/env/logs; root/worker scripts updated.
- [x] HTTP contract/auth supports `IdempotencyMode` `'not-required'` (no key requirement or replay storage) and `AuthorizationRule` `'authenticated'` (valid principal required, handler may narrow type); existing contract checks/tests remain valid.
- [x] `POST /api/v1/auth/login` is public, validates `{ tenantId, email, password }`, returns `{ token, expiresAt, user: { id, name, email } }`, uses the uniform standard `401 unauthenticated` for invalid credentials/unknown tenant, a dedicated `auth` rate-limit bucket keyed by peer address, `idempotency: 'not-required'`, and never logs/persists/stores tokens or passwords.
- [x] `POST /api/v1/auth/logout` requires an authenticated user session (agent credentials get standard `403 forbidden`), revokes only the caller's session idempotently, returns a documented no-content response, is `natural` idempotency, and audits `user.logout`.
- [x] `apps/api/src/auth.ts` dispatches bearer tokens by prefix, authenticates user sessions inside `withTenant`, adds a `user_session` request principal (`actorType: 'user'`, `sessionId`, `authorizationEpoch`, `permissions`), resolves effective permissions via `resolveEffectivePermissionSet({ kind: 'user', userId })`, applies the same action check for agent and session principals, preserves `401`/`403` shapes, expiry/revocation checks, conflicting tenant-header rejection, per-request re-resolution with no cache, and unchanged gated dev fallback.
- [x] User-session wiki writes attribute to `author_type: 'human'` / `author_id: userId` and audit actor type `user`; agent-credential/default attribution behavior remains unchanged; surface/loop changes stay within existing package edges.
- [x] MCP remains agent-`WIKERN_AGENT_TOKEN`-only; no new env vars, dependencies, package edges, role-model/ACL changes, admin API/UI, OIDC/SSO, cookies/CSRF, password reset/MFA, or dev-fallback removal.
- [x] Unit and integration tests cover password/session/token behavior, login/logout endpoints, uniform failures, rate limiting, role allow/deny and mid-session role changes, expiry/revocation/password-change invalidation, cross-tenant isolation, RLS conformance, CLI `--password-stdin`, and wiki human attribution; existing auth/roles/MCP/contract/wiki suites still pass.
- [x] README/PRD/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PROJECT_CONTEXT, ADR 0002/0003/0004 + index, runbook reachability labels, STORY-0009, and `.ai` state/metrics/review updated honestly; local commit only, no push without approval.

## Scope

- Migration `0016` (forward-only) for `app_user.email`, `user_password`, `user_session`, indexes/constraints/RLS.
- `packages/identity` password/session/user modules and public exports.
- `apps/api` auth resolver/principal/contract mode additions, `POST /auth/login` and `POST /auth/logout` routes, wiki author attribution plumbing.
- `apps/worker/src/identity-cli.ts` and root/worker scripts for `--password-stdin` and `user:set-password`.
- Tests, docs, runbooks, `.ai` state.

## Out of scope

- OIDC/SSO, MFA, email verification, password reset/forgot-password, self-registration, browser cookies/CSRF/UI.
- Role/credential/user admin HTTP API or UI, credential rotation/admin API, MCP user-session authentication.
- Per-resource ACLs/spaces/collections, classification filters, role hierarchy, permission caching/projections, `UnitOfWork` widening.
- New environment variables, runtime dependencies, or removal of the gated `ALLOW_HEADER_TENANT` dev fallback.

## Affected modules and files

- Modules (see `docs/CODE_MAP.md`): `@wikern/identity` (sole writer), `apps/api`, `apps/worker`, `@wikern/wiki`/`@wikern/knowledge`/`@wikern/ingestion` actor plumbing as needed, migrations, tests.
- Relevant files/interfaces: `migrations/0016_user_auth_sessions.sql`, `packages/identity/src/index.ts`, `packages/identity/src/internal/*`, `apps/api/src/{auth,contract,rate-limit,server}.ts`, `apps/api/src/routes/auth.ts`, `apps/api/src/routes/wiki.ts`, `apps/worker/src/identity-cli.ts`, `tests/unit/identity-*.test.ts`, `tests/integration/user-auth.test.ts`.
- Direct dependencies: existing `api -> identity` and `worker -> identity` edges; verify no new edges/cycles in `infrastructure/ci/check-architecture.ts`.

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: none expected; `@wikern/identity` remains sole writer of identity tables; no new writer edges.
- Tenant/RLS/append-only/provenance impact: new tables tenant-scoped with forced RLS and tenant-only policies; no unscoped lookup table; parameterized SQL; session/password mutations audited; provenance author type remains honest (`human` vs `agent`).
- Config/security/status-honesty constraints: `process.env` only in `packages/shared/src/config.ts`; no secrets/passwords/tokens in logs, audit, or idempotency storage; uniform login/401 behavior; docs must not describe unimplemented OIDC/ACL/admin features as present.
- ADR required? Yes — `docs/adr/0004-user-authentication-sessions.md` must be accepted before implementation.

## Implementation steps

1. Obtain maintainer approval on ADR 0004 and its five approval questions; record answers in ADR/story.
2. Add migration `0016` with `app_user.email`, `user_password`, `user_session`, indexes/checks/FKs/forced RLS; apply locally and verify RLS conformance.
3. Implement password hashing/validation, session token/CRUD, user email/password/session operations, audit events, and public exports in `@wikern/identity`.
4. Extend contract types/preHandler for `'not-required'` and `'authenticated'`; implement login/logout routes with rate limiting and uniform errors.
5. Extend `apps/api/src/auth.ts` for user session principals and resolution; wire human author attribution through wiki routes/loop.
6. Extend worker CLI/scripts for `--password-stdin` and `identity:user:set-password`; keep existing commands compatible.
7. Add unit/integration tests; update docs/runbooks/state; run targeted checks + `pnpm verify` + Compose-network integration.

## Validation commands

- Targeted unit: `node --test tests/unit/identity-credentials.test.ts tests/unit/identity-permissions.test.ts tests/unit/wiki-api.test.ts` (plus new user-auth unit test).
- `pnpm verify`
- Integration (Compose network): `tests/integration/user-auth.test.ts`, `tests/integration/auth.test.ts`, `tests/integration/roles.test.ts`, `tests/integration/mcp-auth.test.ts`, `tests/integration/api-contract.test.ts`, `tests/integration/wiki-loop.test.ts`, `tests/integration/tenant-isolation.test.ts`.
- Migration/RLS checks: apply `0016` to local Postgres; architecture and RLS conformance checks in `pnpm verify`.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] `docs/CODE_MAP.md`/ADR/docs/runbooks updated if structure/decisions changed
- [x] `.ai/CURRENT_TASK.md`, `.ai/STATE.md`, `.ai/METRICS.md`, `.ai/REVIEW.md` updated
- [x] No secrets/unrelated changes; no push/release without approval

## Risks and dependencies

- Approval gate: implementation must not begin until ADR 0004 is accepted (Track C).
- Password/login paths are security-sensitive: uniform failure timing/body, no token/password leakage, rate limiting not bypassable by caller-controlled headers, and expiry/revocation need explicit tests.
- Email-less existing users cannot log in; docs/CLI output must state this clearly.
- New contract modes must stay narrowly scoped and documented so they do not become authorization/idempotency bypasses for other endpoints.
- Full `pnpm test:integration` remains blocked locally by unavailable `minio/mc` image; use Compose-network targeted runs.

## Decisions and validation notes

- 2026-12-30: ADR 0004 drafted as Proposed and STORY-0009 opened as Draft blocked on ADR approval. No application code, migration, tests, or behavior changed.
- 2026-12-30: Maintainer approved ADR 0004 with all five recommended defaults ("commit, push and continue with development"). Implementation proceeded; planning draft was committed and pushed (`b2e23bb`).
- 2026-12-30: Implemented migration `0016` (`app_user.email` + canonical check + per-tenant partial unique index, `user_password`, `user_session`), `@wikern/identity` password/session APIs and errors, contract modes `'not-required'`/`'authenticated'` + IP-keyed `auth` bucket, HTTP login/logout, bearer prefix dispatch and user-session principal, human wiki actor attribution, CLI `--password-stdin`/`user:set-password`, root/worker scripts.
- 2026-12-30: Logout ambiguity resolved before tests: identity `revokeUserSession` is idempotent (existing revoked row returned without re-audit), while replaying logout over HTTP with a revoked/expired token fails authentication with standard `401 unauthenticated`; agent credentials receive `403 forbidden`. ADR updated accordingly.
- 2026-12-30: Fixed during implementation/tests: session revocation SQL now filters explicit `tenant_id` parameters (avoiding unused-parameter/type error); login maps schema-valid-but-non-RFC-4122 UUIDs/`TenantContextError` to standard `400 invalid_request`; logout maps a concurrently vanished session to `401`; unit test fixture avoids a literal credential-shaped string.
- 2026-12-30 validation: migration `0016` applied locally (16/16, total 16 migrations); `pnpm verify` passed: architecture check (16 modules, 27 migration tables tenant-scoped with forced RLS/policies), typecheck, **247 unit tests passed (0 failed)** (includes 8 new `tests/unit/user-auth.test.ts`). Compose-network integration via `node:24-alpine` on `wikern_default`: `user-auth` (6) + `auth` + `roles` + `api-contract` + `wiki-api` + `wiki-loop` + `rate-limit` + `mcp-auth` + `tenant-isolation` — **70 passed, 0 failed**. Full `pnpm test:integration` not run (environment limitations: unavailable `minio/mc` image and `local-environment` requiring Docker CLI in the test container).
- Remaining gaps stay explicit in README/PRD/ARCHITECTURE/runbooks: OIDC/SSO, password reset/MFA, self-registration, browser cookie/CSRF UI, role/user admin API/UI, MCP user sessions, per-resource ACLs, classification filters, role hierarchy, permission caching/projections, credential rotation/admin API, and removing gated dev fallbacks.
