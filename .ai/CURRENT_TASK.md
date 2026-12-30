# Current Task

- **Task ID:** 2026-12-29-story-0005-agent-bearer-auth
- **Title:** Authenticate API requests with tenant-bound agent credentials
- **Status:** Completed
- **Track:** C — Architecture/security (ADR 0002 Stage 1)
- **Workflow:** `.ai/workflows/ARCHITECTURE.md` + `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0005-agent-bearer-auth.md`
- **ADR:** `docs/adr/0002-authentication-principal-model.md` (Accepted Stage 1)
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/ARCHITECTURE.md`, ADR 0002, CODE_MAP rows), L2 (`apps/api/src/{main,server,contract,controls,tenant-context,idempotency,routes/wiki,routes/organizations}.ts`, `packages/identity`, `packages/shared/src/{config,tenant,audit-entry}.ts`, `migrations/0002,0005,0012`, postgres init grants, worker main, existing integration tests).

## Objective

Implement ADR 0002 Stage 1: tenant-bound hashed agent bearer credentials owned by `@wikern/identity`, enforced on all non-public HTTP routes while keeping the gated dev/test header stand-in.

## Acceptance criteria

All criteria in `docs/stories/STORY-0005-agent-bearer-auth.md` are verified.

## Modified/added files

- Added: `migrations/0013_identity_credentials.sql`, `packages/identity/src/internal/credentials.ts`, `apps/api/src/auth.ts`, `apps/worker/src/identity-cli.ts`, `tests/unit/identity-credentials.test.ts`, `tests/integration/auth.test.ts`, `docs/stories/STORY-0005-agent-bearer-auth.md`
- Updated: `packages/identity/src/index.ts`, `apps/api/src/{controls,tenant-context,routes/organizations,routes/wiki}.ts`, `apps/api/package.json`, `apps/worker/package.json`, root `package.json`, `infrastructure/ci/check-architecture.ts`, `infrastructure/docker/docker-compose.yml`, README/docs/ADR/stories/state/metrics/review.
- Rename prerequisite committed separately as `3611671 Rename project references to Wikern`.

## Validation

- `pnpm run check:architecture`: passed (16 modules; 19 migration tables RLS-enabled/forced/policied)
- `pnpm run typecheck`: passed
- Unit targeted: `node --test tests/unit/wiki-api.test.ts tests/unit/identity-credentials.test.ts` — 12 passed, 0 failed
- Integration Compose-network: `auth.test.ts` + `api-contract.test.ts` + `wiki-api.test.ts` — 31 passed, 0 failed
- `pnpm verify`: architecture check, typecheck, 227 unit tests passed (0 failed) — confirm final run
- Full `pnpm test:integration` not run: `minio/mc` image unavailable

## Remaining work / next action

- STORY-0005 committed locally; nothing pushed. Next options: Stage 2 authorization/scopes (Story 3.2) under ADR 0002, MCP credential support, or product roadmap scoping (stale/conflict detection, maintenance workflows, connectors).
