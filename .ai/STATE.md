# Project State

## Snapshot

- **Repo:** `/Volumes/AI/dev/wikern`, branch `main`.
- **Last committed baseline:** STORY-0004 HTTP history/traversal `de7380f Expose page history and graph traversal over HTTP` (prior: `854e1d6`, `0757381`, `9e53526`, `1a9d112`, `1d96761`; feature baseline `4ba7d64`).
- **Framework installation:** completed and committed locally; nothing pushed.
- **Latest slice (committed locally, not pushed):** Project-wide rename to Wikern completed across packages (`@wikern/*`), code identifiers, env/DB/object-storage dev identifiers, compose project, migrations, tests, docs; intentionally updated historical migration role/comments for the rename per maintainer request.
- **Current capabilities:** wiki loop + stdio MCP server + full HTTP wiki loop/read/list/history/traversal endpoints + deterministic source provenance/retrieval receipts + examples (LangGraph/Google ADK); preview limits unchanged (no bundled LLM/embedding provider, incomplete auth, web is config check only).

## Decisions made (2026-12-29 framework install)

- Reuse existing `AGENTS.md`/README/CONTRIBUTING/SECURITY/runbooks/skill; add concise on-demand docs under `docs/` and task state under `.ai/`, not duplicate documentation.
- OpenCode config: preserve existing permissions/instructions; add verified schema-supported `model` (free DeepSeek default), `agents.title`/`summary` free model overrides, `compaction.auto: true`, `tool_output` truncation (400 lines/20000 bytes). No deprecated properties, extra agents, MCP servers, or automatic provider switching.
- Model routing uses only IDs verified via `opencode models` on OpenCode v2.5.1; manual switch per tier.
- No application code, migrations, dependencies, or runtime behavior changed.

## Validation

- `opencode debug config` loaded repo config after `opencode reload`; `opencode debug agents` listed built-in agents; config top-level keys checked against fetched `https://opencode.ai/config.json` schema.
- `pnpm verify` passed after framework files: architecture check, typecheck, 215 unit tests passed (0 fail).
- No application/schema changes; integration suites not required for docs-only/config framework install (not run).

## Decisions made (2026-12-29 STORY-0001 HTTP wiki API)

- HTTP surface routes delegate to `@wikern/wiki` inside one `withTenant` transaction per request; API owns transport contract only (no direct domain table writes).
- Added deliberate downward edges `api -> wiki`, `api -> ingestion` in `ALLOWED_EDGES`; no cycles; architecture check passes.
- All four endpoints require `Idempotency-Key` (`lookupIdempotent`/`storeIdempotent` in the same transaction as the effect); replays return original status/body, key reuse with different content returns 409 `idempotency_key_reuse`.
- Domain errors map to `{code, correlationId, retryable}`: `InvalidWikiInputError`/`InvalidSourceError`/`InvalidPageError` → 400 `invalid_request`, `SourceNotFoundError`/`PageNotFoundError` → shared padded 404 `not_found`, `StaleEditError` → 409 `stale_edit`, `SlugConflictError` → 409 `slug_conflict`.
- Source ingest response returns source metadata only (not body content); query is `POST` with required idempotency key because it persists an append-only retrieval receipt.

## Validation (STORY-0001)

- Targeted unit: `node --test tests/unit/wiki-api.test.ts` — 5 passed, 0 failed (OpenAPI coverage, schema validation/error shape, auth gate, required key, malformed key).
- Targeted integration via Compose network: `tests/integration/wiki-api.test.ts` — 2 passed, 0 failed (full loop, idempotent replay/reuse, stale edit, provenance, receipt, outbox audit actions, cross-tenant isolation).
- (STORY-0001) `pnpm verify` — architecture check passed, typecheck passed, 220 unit tests passed (0 failed).
- (STORY-0002) `pnpm verify` — architecture check passed, typecheck passed, 224 unit tests passed (0 failed).
- Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image (documented environment constraint).

## Decisions made (2026-12-29 STORY-0002 HTTP wiki reads)

- Added optional `querystring` schema support to `EndpointContract`/`registerEndpoint` so query validation and OpenAPI query parameters stay contract-derived (no new control gaps; Fastify schema validation already wired).
- Read/list routes use `idempotency: 'natural'`, read rate bucket cost 1, and `auditBehavior: 'none'`; they run inside one `withTenant` unit of work and delegate to `@wikern/knowledge`/`@wikern/ingestion`/`@wikern/retrieval` read helpers without SQL or writes in the API.
- `ReceiptNotFoundError` added to the shared 404 `not_found` mapping; missing and cross-tenant resources remain indistinguishable (padded by server hook).
- No new package edges, migrations, or env vars.

## Validation (STORY-0002)

- Targeted unit: `node --test tests/unit/wiki-api.test.ts` — 9 passed, 0 failed.
- Targeted integration via Compose network: `tests/integration/wiki-api.test.ts` — 3 passed, 0 failed.
- `pnpm verify` — architecture check passed, typecheck passed, 224 unit tests passed (0 failed).
- Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image (documented environment constraint).

## Decisions made (2026-12-29 STORY-0003 idempotency hardening)

- One shared `runIdempotent(pool, tenantId, key, request, run)` runs lookup, effect, and response storage inside one `withTenant` transaction, serialized per `(tenant, key)` with `pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text))`.
- Concurrent same-key retries wait, then replay the committed stored response; mismatched content returns `409 idempotency_key_reuse` without effect; rollback leaves no key.
- Removed split pre-transaction lookup/store helpers; no schema, edge, or env changes.

## Validation (STORY-0003)

- `pnpm run typecheck` passed.
- `node --test tests/unit/wiki-api.test.ts` — 9 passed, 0 failed.
- Compose-network integration `tests/integration/api-contract.test.ts tests/integration/wiki-api.test.ts` — 28 passed, 0 failed (adds concurrent same-key/different-content tests for organizations and wiki routes).
- `pnpm verify` — architecture check passed, typecheck passed, 224 unit tests passed (0 failed).
- Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image.

## Decisions made (2026-12-29 STORY-0004 HTTP history/traversal)

- Added `GET /wiki/pages/:slug/history?limit=` (`{ versions: HistoryEntry[] }`, newest first, no bodies, limit 1–500) and `GET /wiki/pages/:slug/reachable?depth=` (`{ pages: [{ pageId, slug, depth }] }`, depth 0–`MAX_LINK_DEPTH` (5), default 2) reusing existing read helpers inside one `withTenant` read.
- Both routes use natural idempotency, read bucket cost 1, standard errors (`not_found` padded 404, `invalid_request`, `unauthenticated`), and no new edges/migrations/config.

## Validation (STORY-0004)

- `pnpm run typecheck` passed.
- `node --test tests/unit/wiki-api.test.ts` — 9 passed, 0 failed.
- Compose-network integration `tests/integration/wiki-api.test.ts` — 4 passed, 0 failed.
- `pnpm verify` — architecture check passed, typecheck passed, 224 unit tests passed (0 failed).
- Full `pnpm test:integration` not run: Compose stack blocked by unavailable `minio/mc` image.

## Decisions made (2026-12-29 project rename — Wikern)

- Maintainer requested removing all old-name references and using Wikern; renamed npm packages (`@wikern/*`), app package names/filters, Fastify decorator (`wikern`), tenant header (`x-wikern-tenant-id`), metric prefix (`wikern_`), token prefix (`wikern_v1_`), database roles/database/dev credentials/object-storage bucket/keys, Compose project (`wikern`), migrations/comments, tests, examples, and docs/state.
- Deliberate exception to the usual no-edit-shipped-migrations rule: historical migrations contained old role identifiers that a fresh database initialized with new roles would reference; updated for consistency with the requested rename before any production release baseline.
- Local Compose data stack recreated under project `wikern` with a fresh volume; old `waiqi_*` volumes/containers were preserved/stopped, not deleted. No git history rewrite performed.

## Validation (project rename)

- `pnpm install --frozen-lockfile` passed with renamed workspace packages.
- `pnpm run check:architecture` passed (16 modules; 19 migration tables RLS-enabled/forced/policied).
- `pnpm run typecheck` passed.
- `pnpm test` — 224 unit tests passed (0 failed).
- Fresh `wikern` Postgres/Valkey stack: all 13 migrations applied; Compose-network integration `tests/integration/api-contract.test.ts tests/integration/wiki-api.test.ts` — 28 passed, 0 failed.
- Full integration suite not run (minio/mc pull unavailable).

## Remaining work / known gaps

- Standalone full PRD and historical standalone ADRs were absent from snapshot; docs summarize repository evidence and flag that limitation.
- STORY-0001 through STORY-0004 are committed locally; push requires explicit approval.
- Authentication/principal resolution remains the gated `ALLOW_HEADER_TENANT` stand-in; proposed decision is drafted in `docs/adr/0002-authentication-principal-model.md` (Status: Proposed) and awaits human approval/open-question answers before implementation.
- Product roadmap items (stale/conflict detection, maintenance workflows, connectors/framework adapters) remain planned and need scoping/story definition before work starts.
- Existing product gaps remain as documented in README/docs/PRD (auth, LLM synthesis, embeddings, UI, framework adapters, maintenance workflows, HTTP read/list endpoints).

## Blockers

- `minio/mc:RELEASE-2025-04-16T18-13-26Z` image pull fails (`pull access denied`), blocking full Compose stack/full integration suite in this environment; Postgres + Valkey targeted integration runs work via Compose network with the `deps` service.

## Next action

Review and decide on proposed `docs/adr/0002-authentication-principal-model.md` (open questions: credential model approval, provisioning mechanism, scope enforcement timing, MCP timing). After acceptance, open a Track C story for identity credentials/auth enforcement. Do not expose API/MCP publicly until auth lands. Run targeted checks then `pnpm verify` plus relevant integration tests; update state/metrics/review after each slice.
