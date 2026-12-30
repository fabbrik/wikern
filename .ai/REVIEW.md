# Review Log

## 2026-12-29 — BMAD Lean framework installation

- **Scope:** Framework files only (`AGENTS.md`, `docs/**`, `.ai/**`, `opencode.jsonc` optional minor README link); no application source, schema, or dependency changes.
- **Reviewer:** Same-session review; independent model review not required for docs/config-only change (no high-risk code path).
- **Acceptance check:** Concise AGENTS with progressive loading; repository-grounded docs/code map/test strategy; workflows/templates/state/model routing/token policy/metrics present; OpenCode config validated; honesty about unverified assumptions.
- **Findings:** No confirmed defects found.
  - Potential risk (low): docs/code map can drift as code changes; mitigated by CODE_MAP update requirement in AGENTS and ADR workflow.
  - Unverified assumption: OpenCode Go Plus subscription consumption/cost per model is not observable in repo tooling; model IDs verified available but cost/allowance not measured.
  - Environment note: full application integration suites were not rerun for this docs/config-only task; `pnpm verify` covers architecture/typecheck/unit and docs runbook tests.
- **Validation evidence:** `opencode debug config`/`opencode debug agents` loaded config (`opencode reload` required for debug output refresh); `pnpm verify` passed (architecture check, typecheck, 215 unit tests, 0 failures). Integration suites not run (no application/DB behavior change).
- **Follow-ups:** None required before user review/commit. Do not push without approval.

## 2026-12-29 — STORY-0001 HTTP wiki API

- **Scope:** `apps/api/src/routes/wiki.ts`, `apps/api/src/main.ts`, `apps/api/package.json`, `pnpm-lock.yaml`, `infrastructure/ci/check-architecture.ts`, unit/integration tests, README/PRD/context/architecture/code map/test strategy/story/state/metrics.
- **Reviewer:** Same-session review against story acceptance criteria and repository constraints; independent model review not used.
- **Acceptance check:** Four endpoints delegate to `@waiqi/wiki` inside `withTenant`; schema validation/tenant gate/required idempotency key/rate limits/standard errors verified; deliberate `api -> wiki`/`api -> ingestion` edges keep graph acyclic; no schema/migration changes; tests cover loop, replay/reuse conflicts, stale edit, provenance, receipts, transactional outbox audit entries, and cross-tenant isolation; docs distinguish implemented behavior from limits.
- **Findings:** No blocking or high-severity defects found.
  - Low risk (pre-existing contract pattern): concurrent requests with the same idempotency key can both pass the pre-lookup; the idempotency insert uses `ON CONFLICT DO NOTHING`, so one effect may run without its response being the stored replay. Domain natural idempotency limits impact; matches `organizations.ts` behavior and can be hardened in a shared contract follow-up.
  - Low risk: `Import` of `SourceSummary` manually omits `content`; if `Source` gains metadata fields, serialization should be reviewed for parity with the schema.
  - Environment limitation: full `pnpm test:integration` could not run because `minio/mc` image pull is refused in this environment; targeted HTTP wiki API integration tests ran against Compose Postgres/Valkey and passed.
- **Validation evidence:** `node --test tests/unit/wiki-api.test.ts` (5/5 pass); Compose-network `node --test --test-concurrency=1 tests/integration/wiki-api.test.ts` (2/2 pass); `pnpm verify` passed (architecture check, typecheck, 220 unit tests, 0 failures).
- **Follow-ups:** Committed locally; do not push without approval. Consider shared idempotency helper hardening as a future story.

## 2026-12-29 — STORY-0002 HTTP wiki reads

- **Scope:** `apps/api/src/contract.ts` (optional querystring schema), `apps/api/src/routes/wiki.ts` (five GET endpoints), unit/integration tests, README/PRD/context/architecture/code map/test strategy/story/state/metrics.
- **Reviewer:** Same-session review against story acceptance criteria and repository constraints; independent model review not used.
- **Acceptance check:** Five routes use `defineEndpoint`/`registerEndpoint`, validated params/querystring, gated tenant resolution, natural idempotency, read rate bucket cost 1, and standard error shape; domain helpers run inside one `withTenant` unit of work; source summaries omit bodies; missing/cross-tenant reads return padded 404; no new edges/migrations/env vars; docs updated honestly.
- **Findings:** No blocking or high-severity defects found.
  - Low risk: querystring relies on Fastify default coercion/validation; covered by unit/integration tests for range and type rejection, and by existing server validation error mapping.
  - Low risk: list endpoints expose popular slugs/pages within the caller's tenant only; authz remains the documented future story.
  - Environment limitation: full `pnpm test:integration` could not run because `minio/mc` image pull is refused; targeted Compose-network integration suite passed.
- **Validation evidence:** `node --test tests/unit/wiki-api.test.ts` (9/9 pass); Compose-network `node --test --test-concurrency=1 tests/integration/wiki-api.test.ts` (3/3 pass); `pnpm verify` passed (architecture check, typecheck, 224 unit tests, 0 failures).
- **Follow-ups:** Commit locally after final check; do not push without approval. Continue with auth/local tenant hardening or history/traversal endpoints per priority.
