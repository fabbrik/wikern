# Current Task

- **Task ID:** 2026-12-29-story-0006-scoped-authorization
- **Title:** Enforce endpoint authorization with credential scopes
- **Status:** Completed
- **Track:** C — Architecture/security (ADR 0002 Stage 2)
- **Workflow:** `.ai/workflows/ARCHITECTURE.md` + `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0006-scoped-authorization.md`
- **ADR:** `docs/adr/0002-authentication-principal-model.md`
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/ARCHITECTURE.md`, ADR 0002, CODE_MAP), L2 (`apps/api/src/{auth,contract,controls,routes/*}.ts`, `packages/identity/src/*`, `migrations/0013`, `apps/worker/src/identity-cli.ts`, auth tests).

## Objective

Enforce declared per-action authorization rules for bearer credentials via credential scopes and make `CONTROL_STATUS.authorization` honest.

## Acceptance criteria

All criteria in `docs/stories/STORY-0006-scoped-authorization.md` are verified.

## Modified/added files

- Added: `migrations/0014_credential_scopes.sql`, `docs/stories/STORY-0006-scoped-authorization.md`
- Updated: `packages/identity/src/{index,internal/credentials}.ts`, `apps/api/src/{auth,contract,controls,routes/organizations,routes/wiki}.ts`, `apps/worker/src/identity-cli.ts`, `tests/unit/{identity-credentials,control-enforcement}.test.ts`, `tests/integration/auth.test.ts`, README/docs/ADR/stories/state/metrics/review.
- Depends on prior local commits `3611671` (Wikern rename) and `3074d67` (bearer auth Stage 1).

## Validation

- `pnpm run check:architecture`: passed
- `pnpm run typecheck`: passed
- Unit targeted: 20 passed; full `pnpm verify`: **228 unit tests passed (0 failed)**
- Compose-network integration: `auth` + `api-contract` + `wiki-api`: **32 passed, 0 failed**; `health` + `rate-limit` + `tenant-isolation`: **39 passed, 0 failed**
- Migration 0014 applied to local `wikern` DB (14/14 total)
- Full `pnpm test:integration` not run: `minio/mc` unavailable; `local-environment` needs Docker CLI in test container

## Remaining work / next action

- STORY-0006 committed locally; nothing pushed. Next options: MCP credential auth (uses same identity scopes), full user/role/effective permission-set/ACL model, or product roadmap scoping (stale/conflict detection, maintenance workflows, connectors). `CONTROL_STATUS.audit` remains unenforced (handler-by-hand audit convention).
