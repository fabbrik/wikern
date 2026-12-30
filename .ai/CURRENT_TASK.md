# Current Task

- **Task ID:** 2026-12-29-story-0003-idempotency-hardening
- **Title:** Harden idempotency-key execution against concurrent duplicates
- **Status:** Completed
- **Track:** B — Feature
- **Workflow:** `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0003-idempotency-hardening.md`
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/CODE_MAP.md` API row), L2 (`apps/api/src/{idempotency,contract,routes/wiki,routes/organizations}.ts`, `migrations/0005_idempotency.sql`, `packages/shared/src/tenant.ts`, integration API contract tests).

## Objective

Make idempotency-key execution atomic and concurrency-safe through one shared helper used by all `key-required` routes.

## Acceptance criteria

All criteria in `docs/stories/STORY-0003-idempotency-hardening.md` are verified.

## Modified files

- Updated: `apps/api/src/idempotency.ts`, `apps/api/src/routes/{wiki,organizations}.ts`, `tests/integration/{api-contract,wiki-api}.test.ts`, `docs/{CODE_MAP,TEST_STRATEGY}.md`, `docs/stories/README.md`, `.ai/{CURRENT_TASK,STATE,METRICS,REVIEW}.md`
- Added: `docs/stories/STORY-0003-idempotency-hardening.md`

## Validation

- `pnpm run typecheck` passed
- `node --test tests/unit/wiki-api.test.ts`: 9 passed, 0 failed
- Compose-network integration `api-contract.test.ts` + `wiki-api.test.ts`: 28 passed, 0 failed
- `pnpm verify`: architecture check passed, typecheck passed, 224 unit tests passed (0 failed)
- Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image

## Remaining work / next action

- Commit locally; then STORY-0004 HTTP page history/graph traversal; authentication ADR/design decision after that. Nothing pushed.
