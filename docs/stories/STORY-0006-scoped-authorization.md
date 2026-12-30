# STORY-0006: Enforce endpoint authorization with credential scopes

- **Story ID:** STORY-0006
- **Status:** Completed
- **Track:** C — Architecture/security (ADR 0002 Stage 2)
- **Owner/date:** implementation agent — 2026-12-29

## Objective

Enforce each protected endpoint's declared `authorization` rule for bearer credentials using per-credential action scopes (including `*` and prefix wildcards), and mark `CONTROL_STATUS.authorization` enforced only once the contract preHandler checks every protected route.

## Business context

STORY-0005 added tenant-bound bearer authentication, but any valid credential could call every endpoint in its tenant. ADR 0002 Stage 2 requires an actual permission check before declaring authorization enforced. Credential scopes provide a minimal, auditable effective permission set without introducing the full user/role model yet.

## Acceptance criteria

- [x] Forward migration `0014_credential_scopes.sql` adds `scopes text[] NOT NULL DEFAULT '{}'` to `agent_credential`; existing credentials fail closed (no scopes => denied) until reissued.
- [x] `@wikern/identity` requires non-empty validated scopes on issuance, returns/persists them, authenticates them, and exposes `allowsAction` supporting exact actions, `*`, and `prefix.*` wildcards.
- [x] `Authorization` preHandler in `registerEndpoint` authenticates + enforces the contract's declared `authorization.action` for every non-public route; missing scope returns the standard `403 forbidden` error shape; success stores `request.wikernPrincipal` for the handler.
- [x] All protected organization/wiki contracts document 403 `forbidden`; handlers read the pre-resolved principal instead of re-authenticating; dev/test gated header fallback retains local bypass semantics (production still refuses it).
- [x] CLI `identity:issue` requires `--scope` (comma-separated actions/wildcards), outputs scopes, and rejects invalid/empty scope lists.
- [x] `CONTROL_STATUS.authorization.enforced` is true with `registerEnforcement('authorization')` adjacent to the enforcement in `apps/api/src/auth.ts`; full user/role/effective permission sets remain future work and documented honestly.
- [x] Unit tests cover scope matching/validation; integration tests cover allowed/denied actions, wildcard behavior, empty/legacy scopes fail closed, cross-tenant isolation, and CLI scoped provisioning; `pnpm verify` passes.
- [x] Docs/ADR/story/state/metrics/review updated; local commit only, no push.

## Scope

- Migration 0014, identity credential scopes/validation/matcher, centralized auth preHandler in `apps/api/src/contract.ts` + `apps/api/src/auth.ts`, handler simplification, contract error schemas, CLI scopes, tests, docs.
- Deliberate edge changes: none (identity/api/worker edges already exist).

## Out of scope

- User accounts/sessions, role hierarchies, per-resource ACLs, authorization epochs/projection fencing, MCP credential auth, removing the dev header stand-in.

## Affected modules and files

- `migrations/0014_credential_scopes.sql` (new), `packages/identity/src/{index,internal/credentials}.ts`, `apps/api/src/{auth,contract,controls,routes/organizations,routes/wiki}.ts`, `apps/worker/src/identity-cli.ts`, tests, docs, `.ai` state.

## Architecture constraints

- Package edges/RLS: no new table/edges; existing `agent_credential` is tenant-scoped with forced RLS; scopes live on the credential row and are read inside the authenticated tenant context.
- Append-only/provenance: unchanged; credential audit entries now include scopes field name.
- Security: fail closed on empty/missing scopes for credentials; scope denial is `403 forbidden` with standard shape; no scope bypass for non-public routes; dev header bypass remains explicitly gated and production-refused.
- ADR: ADR 0002 accepted Stage 2 as credential scope authorization; role/user models remain future work.

## Implementation steps

1. Add migration 0014 and extend identity credentials with scopes + `allowsAction`.
2. Add contract preHandler authentication/authorization using shared auth pool, attach pool in route modules, store principal on request, simplify handlers.
3. Extend CLI with `--scope`; update contract 403 schemas; flip authorization control.
4. Update/add unit and integration tests; validate on Compose Postgres/Valkey.
5. Update docs/ADR/state; run `pnpm verify`; commit locally.

## Validation commands

- `pnpm verify`
- Compose-network `tests/integration/auth.test.ts`, `api-contract.test.ts`, `wiki-api.test.ts`, plus existing auth-sensitive suites
- Fresh/update migration 0014 on local `wikern` Postgres
- Full `pnpm test:integration` remains limited by unavailable `minio/mc` image and Docker CLI in test container.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] Docs/ADR/state updated; local commit only, no push

## Decisions and validation notes

- Credential scopes are stored on `agent_credential` (range-array migration 0014) and read inside the tenant-scoped authentication query. Existing credentials default to empty scopes and fail closed.
- Contract preHandler order: rate limit -> authenticate + authorize (for non-public contracts) -> required Idempotency-Key -> handler. `request.wikernPrincipal` is the single source for handlers; `attachAuthPool` is called by both route modules.
- Dev header fallback continues to bypass credential scope checks locally (same gated stand-in as auth, refused in production); documented in README/ADR.
- Validation evidence:
  - Migration `0014_credential_scopes` applied to local `wikern` DB (14/14 migrations).
  - `pnpm run check:architecture` passed; `pnpm run typecheck` passed.
  - Unit: `node --test tests/unit/identity-credentials.test.ts tests/unit/control-enforcement.test.ts tests/unit/wiki-api.test.ts` — 20 passed; full `pnpm verify` — 228 unit tests passed (0 failed).
  - Compose-network integration: `auth.test.ts` + `api-contract.test.ts` + `wiki-api.test.ts` — 32 passed, 0 failed (includes scoped allow/deny/wildcards/legacy fail-closed/CLI scopes); `health.test.ts` + `rate-limit.test.ts` + `tenant-isolation.test.ts` — 39 passed, 0 failed.
  - Full `pnpm test:integration` not run (minio/mc image unavailable; local-environment Docker CLI limitation).
