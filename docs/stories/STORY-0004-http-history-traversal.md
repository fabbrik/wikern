# STORY-0004: Expose page history and graph traversal over HTTP

- **Story ID:** STORY-0004
- **Status:** Completed
- **Track:** B — Feature
- **Owner/date:** implementation agent — 2026-12-29

## Objective

Complete HTTP read parity with the remaining `@wikern/knowledge` read helpers by exposing append-only page history and bounded graph traversal through the existing endpoint contract.

## Business context

STORY-0001/0002 exposed the wiki loop and current-page/version/source/receipt reads over HTTP. Agents also need to inspect how a page evolved and which pages are reachable from it without switching to MCP or direct package calls.

## Acceptance criteria

- [x] `GET /api/v1/wiki/pages/:slug/history?limit=` returns version history newest first, excluding bodies; limit is validated 1–500.
- [x] `GET /api/v1/wiki/pages/:slug/reachable?depth=` returns the starting page and pages reachable via current-version links up to `depth` (0–5, default 2).
- [x] Both routes use `defineEndpoint`/`registerEndpoint`, schema-validated params/querystring, gated tenant resolution, natural idempotency, read rate bucket, and the standard error shape.
- [x] Missing/other-tenant pages return padded 404 `not_found`; invalid slugs/limits/depth return 400 `invalid_request`; unauthenticated requests return 401 `unauthenticated`.
- [x] Tenant isolation, append-only history, links, and package boundaries remain unchanged; no new edges, migrations, env vars, or domain behavior changes.
- [x] Unit contract/validation tests and integration tests cover history ordering/limits, traversal bounds/current-link behavior, validation, and cross-tenant isolation.
- [x] Docs/story/state/metrics/review updated; local commit only.

## Scope

- Add two GET contracts/endpoints in `apps/api/src/routes/wiki.ts` using `pageHistory` and `traverse` from `@wikern/knowledge`.
- Extend unit/integration tests and documentation.

## Out of scope

- Changes to link semantics, historical-version traversal, pagination cursors, MCP tools, authentication, or UI.

## Affected modules and files

- `apps/api/src/routes/wiki.ts`, `tests/unit/wiki-api.test.ts`, `tests/integration/wiki-api.test.ts`, README/PRD/CODE_MAP/TEST_STRATEGY/story/.ai state.

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: none (`api` already depends on `knowledge`).
- Tenant/RLS/append-only/provenance impact: reads only, inside one `withTenant` unit of work; history excludes bodies; traversal uses existing bounded current-version CTE.
- Config/security/status-honesty constraints: unchanged; `MAX_LINK_DEPTH` bounds validated by schema and domain.
- ADR required? no.

## Implementation steps

1. Add history/traversal schemas, contracts, serializers, and handlers reusing `executeRead`.
2. Extend unit OpenAPI/validation/contract/auth tests.
3. Extend integration read test with history ordering/limit, traversal depth/link behavior, missing/cross-tenant 404s, invalid input, and auth.
4. Run targeted tests and `pnpm verify`; update docs/state and commit locally.

## Validation commands

- `node --test tests/unit/wiki-api.test.ts`
- Compose-network `tests/integration/wiki-api.test.ts`
- `pnpm verify`
- Full `pnpm test:integration` remains blocked by unavailable `minio/mc` image.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] Docs/state updated; local commit only, no push

## Risks and dependencies

- Route ordering between `/wiki/pages/:slug` and static subpaths (`/history`, `/reachable`) relies on Fastify's radix router; covered by unit/integration tests.
- Traversal follows current versions only by design; historical links are not traversed.

## Decisions and validation notes

- Both endpoints reuse `executeRead`, natural idempotency, the read bucket, and existing domain helpers; schemas import `MAX_LINK_DEPTH` so query validation and domain guard agree.
- Validation evidence:
  - `pnpm run typecheck` passed.
  - `node --test tests/unit/wiki-api.test.ts` — 9 passed, 0 failed (OpenAPI includes all seven read/list routes; validation/auth coverage includes history and reachable).
  - Compose-network integration `tests/integration/wiki-api.test.ts` — 4 passed, 0 failed (history newest-first/limit/no bodies; traversal depth 0/default/2; missing/cross-tenant 404s; validation; auth).
  - `pnpm verify` — architecture check passed, typecheck passed, 224 unit tests passed (0 failed).
  - Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image.
