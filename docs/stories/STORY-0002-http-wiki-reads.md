# STORY-0002: Expose wiki read/list helpers over HTTP

- **Story ID:** STORY-0002
- **Status:** Completed
- **Track:** B — Feature
- **Owner/date:** implementation agent — 2026-12-29

## Objective

Complete HTTP parity with the MCP read helpers by exposing tenant-scoped read/list endpoints for pages, versions, sources, and retrieval receipts through the existing Fastify endpoint contract, without duplicating domain logic or adding schema changes.

## Business context

`apps/api` already exposes the four wiki loop operations over HTTP (STORY-0001), and the stdio MCP server exposes read helpers for pages, versions, sources, and receipts. HTTP clients need the same read-side evidence: current pages with provenance/links/backlinks, exact immutable versions for citation verification, source summaries, and replayable retrieval receipts.

## Acceptance criteria

- [x] `GET /api/v1/wiki/pages?limit=` returns page summaries (no bodies), most recently updated first.
- [x] `GET /api/v1/wiki/pages/:slug` returns the current page with its contributing sources, outbound links, and backlinks.
- [x] `GET /api/v1/wiki/versions/:versionId` returns one exact immutable page version.
- [x] `GET /api/v1/wiki/sources?limit=` returns source summaries without content bodies, newest first.
- [x] `GET /api/v1/wiki/receipts/:receiptId` returns a stored retrieval receipt with its ordered hits.
- [x] All routes use `defineEndpoint`/`registerEndpoint`, validate params/query via schemas, resolve tenant via the existing gated stand-in, use natural idempotency (no `Idempotency-Key` required), rate limits, and the standard error shape.
- [x] Missing/other-tenant resources return the padded 404 `not_found`; invalid/unknown domain inputs map to `invalid_request`; auth remains the gated local tenant stand-in.
- [x] Tenant isolation, append-only history, provenance, and package boundaries remain enforced; no new package edges or migrations.
- [x] Unit contract/validation tests and integration tests cover reads, provenance/links/backlinks, version pinning, receipts, validation, and cross-tenant behavior.
- [x] `docs/CODE_MAP.md`, README/PRD/context/architecture status, and `.ai` task state are updated.

## Scope

- Add optional `querystring` schema support to `apps/api/src/contract.ts` so validated query parameters and OpenAPI are derived from the contract.
- Extend `apps/api/src/routes/wiki.ts` with the five read/list endpoints using `@wikern/knowledge`, `@wikern/ingestion`, and `@wikern/retrieval` read helpers inside one `withTenant` unit of work per request.
- Unit and integration tests.

## Out of scope

- Authentication/permission enforcement (future stories).
- Page history endpoint, graph traversal, pagination cursors, or new MCP tools.
- New migrations, providers, stale/conflict detection, or UI work.

## Affected modules and files

- Modules (see `docs/CODE_MAP.md`): API surface, knowledge, ingestion, retrieval, shared contract/controls.
- Relevant files/interfaces: `apps/api/src/contract.ts`, `apps/api/src/routes/wiki.ts`, `tests/unit/wiki-api.test.ts`, `tests/integration/wiki-api.test.ts`, docs/state.
- Direct dependencies: `@wikern/knowledge`, `@wikern/ingestion`, `@wikern/retrieval`, `@wikern/shared`, `@wikern/wiki` (already allowed).

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: none — `api` already has deliberate downward edges to `ingestion`, `knowledge`, and `retrieval`.
- Tenant/RLS/append-only/provenance impact: all reads run inside one `withTenant` unit of work; no direct SQL in the API and no domain writes.
- Config/security/status-honesty constraints: no new env vars; auth unchanged; reads expose no source bodies in list/detail source summaries.
- ADR required? no — internal read parity using existing domain helpers and the existing endpoint contract; record design here.

## Implementation steps

1. Extend `EndpointContract`/`registerEndpoint` with optional `querystring` schema.
2. Add read schemas, endpoint contracts, error mapping (`PageNotFoundError`, `SourceNotFoundError`, `ReceiptNotFoundError`), and handlers.
3. Extend OpenAPI/validation/auth unit tests and integration tests for read/list, provenance/links/backlinks, version pinning, receipts, validation, and cross-tenant isolation.
4. Run targeted tests, `pnpm verify`, and targeted Compose-network integration tests.
5. Update docs/state/metrics/review and commit locally.

## Validation commands

- Targeted unit: `node --test tests/unit/wiki-api.test.ts`
- `pnpm verify`
- Integration against Compose Postgres/Valkey: `tests/integration/wiki-api.test.ts` via Compose `deps` service.
- Full `pnpm test:integration` remains blocked by unavailable `minio/mc` image.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] Docs/state updated, no unrelated changes, local commit only (no push)

## Risks and dependencies

- Querystring validation relies on Fastify's default coercion; tests cover range/type rejection and OpenAPI query parameters.
- Read paths must not leak source content in summaries; schemas/serializers omit it deliberately.
- Integration coverage depends on Compose Postgres/Valkey; full stack remains blocked by image availability.

## Decisions and validation notes

- Routes use `idempotency: 'natural'`, `rateLimit: { bucket: 'read', cost: 1 }`, and `auditBehavior: 'none'` (reads do not write domain tables; receipts are persisted only by query).
- Endpoint paths mirror MCP read helpers: `/wiki/pages`, `/wiki/pages/:slug`, `/wiki/versions/:versionId`, `/wiki/sources`, `/wiki/receipts/:receiptId`.
- Validation evidence:
  - Targeted unit: `node --test tests/unit/wiki-api.test.ts` — 9 passed, 0 failed (OpenAPI coverage for write + read routes, querystring/param validation, auth gate, idempotency semantics).
  - Targeted integration (Compose network, Postgres/Valkey): `tests/integration/wiki-api.test.ts` — 3 passed, 0 failed (existing loop/conflict tests + read/list parity: provenance, links, historical backlinks, immutable versions, receipts, cross-tenant 404/isolation, validation/auth).
  - `pnpm verify` — architecture check passed, typecheck passed, 224 unit tests passed (0 failed).
  - Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image.
