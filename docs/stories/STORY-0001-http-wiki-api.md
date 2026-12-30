# STORY-0001: Expose the framework-neutral wiki loop over HTTP

- **Story ID:** STORY-0001
- **Status:** Completed (committed locally, not pushed)
- **Track:** B — Feature
- **Owner/date:** implementation agent — 2026-12-29

## Objective

Expose the four `@wikern/wiki` loop operations through the existing Fastify endpoint contract, tenant context, idempotency, rate limiting, error shape, and audit behavior, without duplicating domain logic or weakening boundaries.

## Business context

`@wikern/wiki` is already the shared framework-neutral loop and is exposed through the stdio MCP server. The Fastify API foundation currently only exposes organizations, health, readiness, metrics, and OpenAPI. HTTP clients need the same source-backed loop (see `docs/PRD.md` and `docs/ARCHITECTURE.md`).

## Acceptance criteria

- [x] `POST /api/v1/wiki/sources` preserves a source through `ingestWikiSource`, returns source metadata, and is idempotent.
- [x] `POST /api/v1/wiki/sources/:sourceId/update` applies a source through `updateWikiFromSource`, returns the versioned page/provenance summary, and is idempotent.
- [x] `POST /api/v1/wiki/query` queries through `queryWiki`, returns version-pinned citations and a receipt id, and is idempotent.
- [x] `POST /api/v1/wiki/discoveries` saves through `saveDiscovery`, returns the versioned page result, and is idempotent.
- [x] Every route uses `defineEndpoint`/`registerEndpoint`, validates request schemas, resolves tenant via the existing stand-in, requires `Idempotency-Key`, applies rate limits, and returns the single error shape for validation/domain/not-found errors.
- [x] Tenant isolation, append-only history, provenance, and package boundaries remain enforced; only deliberate downward edges are added.
- [x] Unit contract/validation tests and integration tests cover the loop, idempotency, conflicts, and cross-tenant behavior.
- [x] `docs/CODE_MAP.md`, architecture/README status, and `.ai` task state are updated.

## Scope

- New API route module for the four wiki loop operations, wired in `apps/api/src/main.ts`.
- Deliberate API package dependency edges to `@wikern/wiki` and `@wikern/ingestion` for loop orchestration and domain error mapping.
- Unit and integration tests.

## Out of scope

- Authentication/permission enforcement (still tracked as future stories).
- Read/list endpoints for pages, sources, versions, or receipts over HTTP.
- LLM/embedding providers, stale/conflict detection, new migrations, or UI work.

## Affected modules and files

- Modules (see `docs/CODE_MAP.md`): API surface, wiki orchestrator, knowledge, ingestion, retrieval, shared contract/controls.
- Relevant files/interfaces: `apps/api/src/routes/wiki.ts` (new), `apps/api/src/main.ts`, `apps/api/package.json`, `infrastructure/ci/check-architecture.ts` (`ALLOWED_EDGES`), `tests/unit/wiki-api.test.ts` (new), `tests/integration/wiki-api.test.ts` (new).
- Direct dependencies: `@wikern/wiki`, `@wikern/ingestion`, `@wikern/knowledge`, `@wikern/retrieval` (already allowed), `@wikern/shared`.

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: add `wiki` and `ingestion` to `api` allowed edges; both are downward edges into existing domain modules, no cycles.
- Tenant/RLS/append-only/provenance impact: all loop operations run inside one `withTenant` unit of work per request; no direct table writes from the API; existing triggers/modules remain untouched.
- Config/security/status-honesty constraints: no new env vars, no weakened auth/RLS, no invented endpoints in docs; auth remains the existing gated tenant-header stand-in.
- ADR required? no — follows the existing surface-over-wiki architecture and established endpoint contract; record design in this story and code comments.

## Implementation steps

1. Add API route contracts and handlers over `@wikern/wiki` with shared idempotency/domain-error helpers.
2. Wire routes in `apps/api/src/main.ts` and add deliberate package edges/dependencies.
3. Add unit tests for contract registration, validation, auth errors, and required idempotency keys.
4. Add integration tests for ingest → update → query → save, replay/conflict behavior, and tenant isolation.
5. Update `docs/CODE_MAP.md`, `docs/ARCHITECTURE.md`, `README.md`, and `.ai` state/metrics/review.

## Validation commands

- Targeted unit tests: `node --test tests/unit/wiki-api.test.ts`
- `pnpm verify`
- Integration (`pnpm test:integration` with Compose) if DB/API/MCP behavior changes: `tests/integration/wiki-api.test.ts` against Postgres/Valkey.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] `docs/CODE_MAP.md`/ADR/docs updated if structure/decisions changed
- [x] `.ai/CURRENT_TASK.md`, `.ai/STATE.md`, `.ai/METRICS.md` updated
- [x] No secrets/unrelated changes; no push/release without approval

## Risks and dependencies

- Adding API → `wiki`/`ingestion` edges changes the declared dependency graph; confirmed consistent with the MCP surface pattern and checked by the architecture gate.
- Integration test execution needs Compose Postgres/Valkey and migrations; record any environment limitation honestly.
- Query is a POST with a required idempotency key because it persists an append-only retrieval receipt; document that contract accurately.

## Decisions and validation notes

- Endpoint paths follow `/api/v1/wiki/...` so all four loop operations are discoverable together; no duplicate domain logic.
- All four operations require `Idempotency-Key`; replays return the original status/body and conflicts with different request content return `idempotency_key_reuse`.
- Domain errors map to the standard error shape: invalid input → 400 `invalid_request`, missing/inaccessible resources → 404 `not_found`, stale edits/slug conflicts → 409 `stale_edit`/`slug_conflict`.
- Validation evidence:
  - Targeted unit: `node --test tests/unit/wiki-api.test.ts` — 5 passed, 0 failed.
  - Targeted integration (Compose network, Postgres/Valkey): `tests/integration/wiki-api.test.ts` — 2 passed, 0 failed (loop, replay/reuse conflicts, stale edit, provenance, receipts, audit outbox entries, cross-tenant isolation).
  - `pnpm verify` — architecture check passed, typecheck passed, 220 unit tests passed (0 failed).
  - Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image (see TEST_STRATEGY environment constraints).
