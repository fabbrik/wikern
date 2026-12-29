# Current Task

- **Task ID:** 2026-12-29-story-0001-http-wiki-api
- **Title:** Expose framework-neutral wiki loop over HTTP
- **Status:** Completed
- **Track:** B — Feature
- **Workflow:** `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0001-http-wiki-api.md`
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/CODE_MAP.md` API/wiki rows, story template), L2 (`apps/api/src/{contract,controls,idempotency,rate-limit,server,main}.ts`, `routes/organizations.ts`, `apps/mcp/src/{operations,tools,protocol}.ts`, `packages/wiki/src/internal/loop.ts`, knowledge/ingestion/retrieval public interfaces and error classes, relevant integration tests).

## Objective

Expose `ingestWikiSource`, `updateWikiFromSource`, `queryWiki`, and `saveDiscovery` through the Fastify endpoint contract with tenant scoping, idempotency, rate limits, standard errors, and tests; no app behavior outside the new routes.

## Acceptance criteria

All criteria in `docs/stories/STORY-0001-http-wiki-api.md` are verified (evidence recorded there and in `.ai/STATE.md`).

## Modified files

- Added: `apps/api/src/routes/wiki.ts`, `tests/unit/wiki-api.test.ts`, `tests/integration/wiki-api.test.ts`, `docs/stories/STORY-0001-http-wiki-api.md`
- Updated: `apps/api/src/main.ts`, `apps/api/package.json`, `pnpm-lock.yaml`, `infrastructure/ci/check-architecture.ts`, `README.md`, `docs/{CODE_MAP,ARCHITECTURE,PRD,PROJECT_CONTEXT,TEST_STRATEGY}.md`, `docs/stories/README.md`, `.ai/{CURRENT_TASK,STATE,METRICS,REVIEW}.md`

## Validation

- `node --test tests/unit/wiki-api.test.ts`: 5 passed, 0 failed
- `tests/integration/wiki-api.test.ts` via Compose network: 2 passed, 0 failed
- `pnpm verify`: architecture check passed, typecheck passed, 220 unit tests passed (0 failed)
- Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image

## Remaining work / next action

- Committed locally; nothing pushed. Next development slice: HTTP read/list endpoints or authentication story as prioritized; run full integration suite when Compose image availability is resolved.
