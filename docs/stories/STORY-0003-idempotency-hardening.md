# STORY-0003: Harden idempotency-key execution against concurrent duplicates

- **Story ID:** STORY-0003
- **Status:** Completed
- **Track:** B — Feature
- **Owner/date:** implementation agent — 2026-12-29

## Objective

Make idempotency-key execution atomic and concurrency-safe through one shared helper used by all `key-required` routes, so concurrent retries with the same key cannot duplicate an effect or return a non-stored response.

## Business context

`.ai/REVIEW.md` (STORY-0001) recorded that the pre-lookup + `ON CONFLICT DO NOTHING` pattern allows two concurrent requests with the same key to both pass the lookup and both run the effect; one response is stored, while the other returned response is not replayable. Route-specific copies of that logic also made the defect likely to recur.

## Acceptance criteria

- [x] One shared `runIdempotent` helper in `apps/api/src/idempotency.ts` owns lookup, effect execution, response storage, and per-key serialization inside a single tenant-scoped transaction.
- [x] Concurrent requests with the same key and same content execute the effect once and both return the same stored status/body.
- [x] Concurrent requests with the same key and different content return `409 idempotency_key_reuse` without replaying or duplicating an effect.
- [x] `routes/wiki.ts` and `routes/organizations.ts` both use the shared helper; no direct pre-lookup/store logic remains in route files.
- [x] Failed domain operations still roll back effects and leave no stored key; replays, tenant scoping, error shapes, rate limits, and contract checks remain unchanged.
- [x] Unit tests cover helper/error contracts; integration tests prove concurrent single-effect behavior on both wiki and organization routes.
- [x] Docs/state/metrics/review updated; no new schema, package edges, or env vars.

## Scope

- Refactor `apps/api/src/idempotency.ts` to provide `runIdempotent` with transaction-scoped advisory serialization per `(tenant, key)` and in-transaction lookup/store.
- Update both write route modules to use it.
- Add tests and update docs/state.

## Out of scope

- Changing the `Idempotency-Key` header format, retention window/cleanup, or request-hash semantics.
- Authentication/authorization or UI behavior.

## Affected modules and files

- `apps/api/src/idempotency.ts`, `apps/api/src/routes/wiki.ts`, `apps/api/src/routes/organizations.ts`, `tests/unit/*`, `tests/integration/*`, docs/state.

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact: none.
- Tenant/RLS/append-only/provenance impact: all idempotency access remains in one `withTenant` unit of work with parameterized SQL; advisory lock is transaction-scoped and released on commit/rollback.
- Config/security/status-honesty constraints: no new config; no weakening of required-key or mismatch enforcement.
- ADR required? no — hardening of existing contract implementation.

## Implementation steps

1. Implement `runIdempotent(pool, tenantId, key, request, run)` inside `withTenant`; acquire `pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))`, re-read the stored row, replay or reject mismatch, otherwise run the effect and insert the stored response in the same transaction.
2. Refactor wiki and organization handlers to call the helper.
3. Add concurrent-request integration tests (first-request replay equality, single stored effect, key reuse mismatch) and targeted unit coverage where useful.
4. Validate with targeted tests and `pnpm verify`; update docs/state and commit locally.

## Validation commands

- `node --test tests/unit/wiki-api.test.ts`
- Compose-network `tests/integration/wiki-api.test.ts`, `tests/integration/api-contract.test.ts`
- `pnpm verify`
- Full `pnpm test:integration` remains blocked by unavailable `minio/mc` image.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and required integration tests)
- [x] Docs/state updated; local commit only, no push

## Risks and dependencies

- Advisory locks serialize only identical `(tenant, key)` pairs; unrelated keys proceed concurrently.
- Integration concurrency tests depend on Compose Postgres/Valkey and a pool with >=2 connections.

## Decisions and validation notes

- Serialization uses `pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))` inside the same tenant-scoped transaction as lookup/effect/store; hash collisions can only over-serialize unrelated keys, never break correctness.
- Removed the split pre-transaction `lookupIdempotent`/`storeIdempotent` path; both routes go through `runIdempotent`.
- Validation evidence:
  - `pnpm run typecheck` passed.
  - `node --test tests/unit/wiki-api.test.ts` — 9 passed, 0 failed.
  - Compose-network integration `tests/integration/api-contract.test.ts tests/integration/wiki-api.test.ts` — 28 passed, 0 failed (includes concurrent same-key replay and concurrent mismatch single-effect tests on organizations and wiki routes).
  - `pnpm verify` — architecture check passed, typecheck passed, 224 unit tests passed (0 failed).
  - Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image.
