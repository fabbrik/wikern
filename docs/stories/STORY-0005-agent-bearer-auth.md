# STORY-0005: Authenticate API requests with tenant-bound agent credentials

- **Story ID:** STORY-0005
- **Status:** Completed
- **Track:** C — Architecture/security (ADR 0002 approved for Stage 1 via maintainer "continue" instruction)
- **Owner/date:** implementation agent — 2026-12-29

## Objective

Replace production reliance on the tenant-header stand-in with revocable, hashed, tenant-bound bearer credentials owned by `@wikern/identity`, enforced by every non-public HTTP route; keep the header fallback dev/test-only behind `ALLOW_HEADER_TENANT`.

## Business context

ADR 0002 (`docs/adr/0002-authentication-principal-model.md`) identifies the current `X-wikern-Tenant-Id` stand-in as a complete authorization bypass that is refused in production but leaves API authentication unimplemented. Agents need real, revocable credentials that preserve RLS isolation and attribute page writes to the calling agent.

## Acceptance criteria

- [x] New forward migration `0013_identity_credentials.sql` creates `agent` and `agent_credential` tables with `tenant_id`, ENABLE + FORCE RLS, tenant policies, and unique `(tenant_id, token_hash)`; architecture migration gate passes.
- [x] `@wikern/identity` implements agent creation, credential issuance (opaque `wikern_v1_<tenant>_<secret>` token), authentication (hash lookup in tenant context, expiry/revocation checks), and revocation, with audit entries; plaintext tokens are never stored.
- [x] Shared API auth resolver accepts `Authorization: Bearer <token>`, resolves the principal `{ tenantId, agentId, credentialId }`, rejects malformed/unknown/revoked/expired tokens and conflicting tenant headers with the standard `401 unauthenticated` shape.
- [x] Every non-public HTTP route (organizations + wiki writes/reads) resolves the tenant/principal through the shared resolver; `ALLOW_HEADER_TENANT` remains a dev/test-only fallback and production config still refuses it.
- [x] Wiki loop writes attribute pages to the authenticated agent id; bearer-auth requests work without a tenant header and are tenant-isolated by RLS.
- [x] `CONTROL_STATUS.auth.enforced` is true with `registerEnforcement('auth')` adjacent to the resolver; `authorization` stays honestly unenforced pending Story 3.2.
- [x] CLI provisioning (`pnpm identity:issue`, `pnpm identity:revoke`) works with worker-role environment, writes audit entries, and prints token plaintext once.
- [x] Unit tests (token parsing/config/control/route validation) and integration tests (identity package, HTTP bearer auth, revocation/expiry, cross-tenant, header stand-in) pass; `pnpm verify` passes.
- [x] README/PRD/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/ADR/state/metrics/review updated honestly; MCP auth remains a documented follow-up.

## Scope

- Migration 0013, `@wikern/identity` credentials module, API `auth.ts` + route integration, identity CLI in `apps/worker`, unit/integration tests, docs/state.
- Deliberate edges: `api -> identity`, `worker -> identity`, deps/lockfile.

## Out of scope

- Fine-grained authorization/scopes/roles (Story 3.2), session cookies/OIDC/JWT, credential rotation API/UI, MCP credential support (follow-up), removing dev header stand-in.

## Affected modules and files

- `migrations/0013_identity_credentials.sql` (new), `packages/identity/src/{index,internal/credentials}.ts`, `apps/api/src/{auth.ts,routes/organizations.ts,routes/wiki.ts,controls.ts}`, `apps/worker/src/identity-cli.ts`, package manifests/`pnpm-lock.yaml`, `infrastructure/ci/check-architecture.ts`, tests, docs.

## Architecture constraints

- Package edges: add `api -> identity`, `worker -> identity`; no cycles; identity owns its tables and uses `shared`/`audit` only.
- Tenant/RLS/appends: both new tables tenant-scoped with ENABLE + FORCE RLS; token lookup runs inside `withTenant` derived from the token's tenant id; no RLS bypass on request paths; credential issuance/revocation audit via outbox in same transaction.
- Config/security: no new env vars or static secrets; production still refuses `ALLOW_HEADER_TENANT`; tokens never logged; existing error shape preserved.
- ADR: `docs/adr/0002-authentication-principal-model.md` updated to Accepted (Stage 1) with resolved decisions.

## Implementation steps

1. Add migration 0013 and identity credentials module.
2. Add API auth resolver and integrate every protected route, attributing wiki writes to the agent.
3. Add CLI issue/revoke in worker app; add package edges/deps.
4. Add unit/integration tests and validate against Compose Postgres/Valkey.
5. Update docs/state; run `pnpm verify`; commit locally.

## Validation commands

- Unit: `node --test tests/unit/*.test.ts` via `pnpm verify`
- Integration targeted: Compose-network `tests/integration/auth.test.ts`, `api-contract.test.ts`, `wiki-api.test.ts`, `tenant-isolation.test.ts`
- CLI smoke: issue/revoke with worker env against local Compose Postgres
- Full `pnpm test:integration` remains blocked by unavailable `minio/mc` image.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] Docs/ADR/state updated; local commit only, no push

## Risks and dependencies

- `CONTROL_STATUS.auth` flip requires auth registration before `buildServer()` assertion; routes import `auth.ts` so module load wires it.
- Credential provisioning depends on migrations being applied and worker-role environment; CLI connects via `DATABASE_URL` with `withTenant`.
- No authorization/scopes yet: any valid credential for a tenant can call all endpoints in that tenant until Story 3.2; documented honestly.

## Decisions and validation notes

- Stage 1 implemented under ADR 0002 using recommended defaults (opaque tenant-bound bearer credentials, worker-env CLI using app-role `DATABASE_URL` inside `withTenant`, authorization scopes deferred to Story 3.2, MCP auth deferred).
- `resolvePrincipal` handles bearer tokens before the gated dev/test header fallback; principal `{ tenantId, actorId, credentialId }` flows into wiki writes as `agentId`; reads use only tenant id.
- `CONTROL_STATUS.auth.enforced=true` plus `registerEnforcement('auth')` in `auth.ts`; `authorization` remains unenforced.
- Validation evidence:
  - `pnpm run check:architecture` and `pnpm run typecheck` passed; architecture check sees 16 modules, 19 migration tables RLS-enabled/forced/policied.
  - Unit: `node --test tests/unit/wiki-api.test.ts tests/unit/identity-credentials.test.ts` — 12 passed, 0 failed (plus full `pnpm verify` unit suite).
  - Compose-network integration: `tests/integration/auth.test.ts tests/integration/api-contract.test.ts tests/integration/wiki-api.test.ts` — 31 passed, 0 failed (includes CLI provisioning/revocation and bearer-auth loop attribution).
  - `pnpm verify` — architecture check passed, typecheck passed, 227 unit tests passed (0 failed).
  - Additional Compose-network suites: `health`, `rate-limit`, `tenant-isolation`, `audit-ledger` (65 passed) and `outbox`, `retention`, `usage`, `wiki-loop`, `mcp-official-client` (58 passed) — all passed after the project rename.
  - Full `pnpm test:integration` not run (minio/mc image unavailable; `local-environment.test.ts` requires Docker CLI inside the test container).
