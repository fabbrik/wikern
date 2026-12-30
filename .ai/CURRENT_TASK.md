# Current Task

- **Task ID:** 2026-12-29-story-0002-http-wiki-reads
- **Title:** Expose wiki read/list helpers over HTTP
- **Status:** Completed
- **Track:** B — Feature
- **Workflow:** `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0002-http-wiki-reads.md`
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/CODE_MAP.md` API/wiki rows, story template), L2 (`apps/api/src/{contract,server,tenant-context}.ts`, `routes/{organizations,wiki}.ts`, `apps/mcp/src/{operations,tools}.ts`, `packages/{knowledge,ingestion,retrieval}/src/index.ts` and internal read helpers/errors, existing wiki API tests).

## Objective

Add tenant-scoped HTTP read/list endpoints for pages, versions, sources, and retrieval receipts with contract validation, natural idempotency, rate limits, standard errors, and tests; no schema or domain behavior changes.

## Acceptance criteria

All criteria in `docs/stories/STORY-0002-http-wiki-reads.md` are verified (evidence recorded there and in `.ai/STATE.md`).

## Modified files

- Updated: `apps/api/src/contract.ts` (optional `querystring` schema), `apps/api/src/routes/wiki.ts` (five GET endpoints + serializers + receipt 404 mapping), `tests/unit/wiki-api.test.ts`, `tests/integration/wiki-api.test.ts`, `README.md`, `docs/{CODE_MAP,ARCHITECTURE,PRD,PROJECT_CONTEXT,TEST_STRATEGY}.md`, `docs/stories/README.md`, `.ai/{CURRENT_TASK,STATE,METRICS,REVIEW}.md`
- Added: `docs/stories/STORY-0002-http-wiki-reads.md`

## Validation

- `node --test tests/unit/wiki-api.test.ts`: 9 passed, 0 failed
- `tests/integration/wiki-api.test.ts` via Compose network: 3 passed, 0 failed
- `pnpm verify`: see `.ai/STATE.md` for exact result
- Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image

## Remaining work / next action

- Local commit for this slice; nothing pushed. Next slices: authentication/local tenant hardening, HTTP page history/graph traversal, or shared idempotency-helper hardening as prioritized.
