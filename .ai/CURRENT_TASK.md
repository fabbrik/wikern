# Current Task

- **Task ID:** 2026-12-29-story-0004-http-history-traversal
- **Title:** Expose page history and graph traversal over HTTP
- **Status:** Completed
- **Track:** B — Feature
- **Workflow:** `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0004-http-history-traversal.md`
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/CODE_MAP.md` API/knowledge rows), L2 (`apps/api/src/routes/wiki.ts`, `packages/knowledge/src/internal/{pages,links}.ts`, existing wiki API tests).

## Objective

Add `GET /api/v1/wiki/pages/:slug/history` and `/reachable` over existing `pageHistory`/`traverse` helpers with contract validation and tests.

## Acceptance criteria

All criteria in `docs/stories/STORY-0004-http-history-traversal.md` are verified.

## Modified files

- Updated: `apps/api/src/routes/wiki.ts`, `tests/unit/wiki-api.test.ts`, `tests/integration/wiki-api.test.ts`, `README.md`, `docs/{PRD,CODE_MAP,TEST_STRATEGY}.md`, `docs/stories/README.md`, `.ai/{CURRENT_TASK,STATE,METRICS,REVIEW}.md`
- Added: `docs/stories/STORY-0004-http-history-traversal.md`

## Validation

- `pnpm run typecheck` passed
- `node --test tests/unit/wiki-api.test.ts`: 9 passed, 0 failed
- Compose-network integration `tests/integration/wiki-api.test.ts`: 4 passed, 0 failed
- `pnpm verify`: architecture check passed, typecheck passed, 224 unit tests passed (0 failed)
- Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image

## Remaining work / next action

- Story 4 is committed locally. Proposed `docs/adr/0002-authentication-principal-model.md` awaits human approval and answers to its open questions before any Track C auth implementation. Product roadmap items (stale/conflict detection, maintenance workflows, connectors) need scoping. Nothing pushed.
