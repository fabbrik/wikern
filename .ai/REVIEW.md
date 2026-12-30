# Review Log

## 2026-12-30 — Second documentation critique and authorized publication

- **Reviewer/scope:** Same-session second pass over revised onboarding, MCP/HTTP/identity guides and relevant retrieval runbooks, verified against source. User explicitly requested commit and push.
- **Medium, fixed:** HTTP guide suggested the default demo to populate an existing tenant, but it creates a separate tenant by default. Added explicit same-tenant invocation and an HTTP ingest → update → query walkthrough.
- **Medium, fixed:** Empty-retrieval/search-unavailable runbooks labeled all behavior unimplemented despite current lexical queries, empty citations/receipts, and propagated SQL failures. Documented current behavior separately from planned permission filtering/search-service recovery; corrected runbook index and unsupported retrieval timing claim.
- **Low, fixed:** API guide had no concrete write example or warning that idempotency keys span endpoints and query retries replay old results. Added examples and retry guidance.
- **Remaining critique:** Fresh full-stack onboarding remains unverified; new HTTP examples are source/schema and shell-syntax checked only. Identity command reference is still dense and would benefit from a future task-oriented user-login walkthrough. Other legacy runbooks remain partly planning specifications, explicitly labeled; this is not a claim of a complete operational manual. GitHub About description remains stale (not changed by repository commit).
- **Validation:** `corepack pnpm verify` passed architecture/typecheck and 247 unit tests; 122 local links/anchors across 53 public docs resolved; HTTP snippets passed `sh -n`; diff whitespace check passed. No integration/full-stack run or full history-secret audit.
- **Delivery:** Explicit user authorization covers commit/push. Fetched origin: main ahead by three existing commits (`00f8354`, `c8f785d`, `3dfdc64`), no divergence. Those precede this documentation commit in the push. Untracked `wikern.code-workspace` excluded. Commit/push outcome is recorded in git and final handoff.

## 2026-12-30 — Public documentation review

- **Scope/reviewer:** Same-session documentation review against code/config/manifests and public repository metadata; no independent agent or implementation change.
- **Medium, fixed — First-run setup incomplete:** README issued credentials without loading environment or seeding a tenant; demo instructions omitted `.env` creation in the local setup. Added ordered quick start and explicit identity prerequisites.
- **Medium, fixed — Misleading operational/security wording:** Migration README claimed worker startup applied repository migrations; worker source and Compose show a separate migrate service. SECURITY called authentication incomplete without identifying the implemented controls or actual remaining gaps. Both corrected; dev fallback and published ports made explicit.
- **Low, fixed — Readability/navigation:** README mixed introduction, transport references, and a dense identity manual. Split guides, added documentation index, simplified product scope, made all table API prefixes explicit, used an absolute MCP client launch path, and replaced literal-password examples. Fixed runbook log-stream wording and explained historical planning references.
- **Low, open — Remote metadata:** GitHub About says MCP is planned despite its implementation. Suggested replacement: “A persistent, source-backed wiki for AI agents. Development preview with an HTTP API and stdio MCP server.” Remote settings were not changed.
- **Validation gap:** A fresh full-stack quick-start/demo and integration suite were not run; only existing Postgres/Valkey services are running. The previously recorded MinIO image issue was not re-tested. Documentation checks do not establish production readiness or constitute a complete security/history-secret audit.
- **Public status:** Read-only GitHub metadata confirms repository is already public. Private vulnerability reporting is linked on its Security page.
- **Validation:** `corepack pnpm verify` with pinned pnpm 10.18.0 on Node v26.3.0: architecture/typecheck and 247 unit tests passed; 121 local Markdown links/anchors across 53 public docs resolved; `git diff --check` passed.
- **Disposition:** Documentation is prepared for review as a development preview. Changes remain local; no commit, push, release, or repository-setting mutation. Existing untracked workspace file preserved.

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
- **Acceptance check:** Four endpoints delegate to `@wikern/wiki` inside `withTenant`; schema validation/tenant gate/required idempotency key/rate limits/standard errors verified; deliberate `api -> wiki`/`api -> ingestion` edges keep graph acyclic; no schema/migration changes; tests cover loop, replay/reuse conflicts, stale edit, provenance, receipts, transactional outbox audit entries, and cross-tenant isolation; docs distinguish implemented behavior from limits.
- **Findings:** No blocking or high-severity defects found.
  - Low risk (pre-existing contract pattern, **closed in STORY-0003**): concurrent requests with the same idempotency key could both pass the pre-lookup; the idempotency insert used `ON CONFLICT DO NOTHING`, so one effect could run without its response being the stored replay. Domain natural idempotency limited impact; resolved by shared `runIdempotent` serialization.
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

## 2026-12-29 — STORY-0003 idempotency hardening

- **Scope:** `apps/api/src/idempotency.ts`, `apps/api/src/routes/{wiki,organizations}.ts`, integration tests, CODE_MAP/TEST_STRATEGY/story/state/metrics/review.
- **Reviewer:** Same-session review against story acceptance criteria; independent model review not used.
- **Acceptance check:** Single shared helper wraps lookup/effect/store in one `withTenant` transaction serialized per `(tenant, key)` via transaction-scoped advisory lock; mismatch returns 409 without effect; rollback leaves no key; both routes refactored; no schema/edge/env changes.
- **Findings:** No blocking or high-severity defects found.
  - Low risk: advisory lock hash collisions can serialize unrelated keys (latency only, no correctness impact).
  - Verified behavior: concurrent same-key requests both return 201 with identical body and one stored effect; concurrent same-key different bodies return [201, 409] with one effect; mismatch code is `idempotency_key_reuse`; existing replay/rollback/tenant tests still pass.
- **Validation evidence:** `pnpm run typecheck`; `node --test tests/unit/wiki-api.test.ts` (9/9); Compose-network `tests/integration/api-contract.test.ts tests/integration/wiki-api.test.ts` (28/28); `pnpm verify` (architecture check, typecheck, 224 unit tests, 0 failures).
- **Follow-ups:** Commit locally; do not push without approval.

## 2026-12-29 — STORY-0004 HTTP history/traversal

- **Scope:** `apps/api/src/routes/wiki.ts` (two GET endpoints/schemas), unit/integration tests, README/PRD/CODE_MAP/TEST_STRATEGY/story/state/metrics/review.
- **Reviewer:** Same-session review against story acceptance criteria; independent model review not used.
- **Acceptance check:** Both routes use `defineEndpoint`/`registerEndpoint`, schema params/querystring, gated tenant resolution, natural idempotency, read bucket, standard errors; reuse existing `pageHistory`/`traverse` inside one `withTenant` read; no bodies in history; depth bound shares `MAX_LINK_DEPTH`; no new edges/migrations/env vars; docs updated.
- **Findings:** No blocking or high-severity defects found.
  - Low risk: route matching between `/pages/:slug` and `/pages/:slug/{history,reachable}` relies on Fastify radix routing; explicitly covered by unit OpenAPI tests and integration requests.
  - Verified behavior: history newest-first with limit enforcement; traversal depth 0/default/2 behavior, missing/cross-tenant padded 404s, invalid input 400, auth 401.
- **Validation evidence:** `pnpm run typecheck`; `node --test tests/unit/wiki-api.test.ts` (9/9); Compose-network `tests/integration/wiki-api.test.ts` (4/4); `pnpm verify` (architecture check, typecheck, 224 unit tests, 0 failures).
- **Follow-ups:** Commit locally; auth remains Track C and requires an ADR + explicit scope decision before implementation.

## 2026-12-29 — Project rename to Wikern

- **Scope:** repository-wide rename of packages, code identifiers, env/DB/object-storage dev identifiers, compose project, migrations/comments, tests, examples, docs/state.
- **Reviewer:** Same-session review; maintainer explicitly requested removing all old-name references.
- **Findings:** no leftover old-name references in working tree; generated node_modules stale scope link removed; fresh compose stack and all migrations pass. Historical migrations were edited to match renamed roles (explicit maintainer-requested exception before a production release baseline); git history not rewritten.
- **Validation evidence:** `pnpm install --frozen-lockfile`; `check:architecture`; `typecheck`; 224 unit tests; fresh `wikern` Postgres/Valkey migration + Compose-network `api-contract`/`wiki-api` 28 pass.

## 2026-12-29 — STORY-0005 agent bearer authentication

- **Scope:** `migrations/0013_identity_credentials.sql`, `packages/identity`, `apps/api/src/auth.ts`, route integration, `apps/worker/src/identity-cli.ts`, manifests/edges/root scripts, unit/integration tests, ADR/docs/state.
- **Reviewer:** Same-session review against ADR 0002 Stage 1 and story acceptance criteria; independent model review not used.
- **Acceptance check:** bearer credentials enforced on all non-public routes before gated dev header fallback; token hashes only stored; tenant lookup via embedded tenant id keeps RLS intact; expired/revoked/unknown/malformed tokens and tenant-header mismatch return standard 401; wiki writes attributed to authenticated agent; auth control enforced; authorization honestly left unenforced; CLI issue/revoke audited and covered by integration test; no new env vars.
- **Findings:** no blocking or high-severity defects found.
  - Low risk: token carries visible tenant id (not a secret) and authentication adds one DB lookup per request; tokens never stored plaintext or logged, authorization header redaction already configured.
  - Low risk: any valid credential for a tenant can call all endpoints in that tenant until Story 3.2 scopes/roles land; documented in README/PRD/ARCHITECTURE/ADR.
  - Follow-up: remove dev header stand-in and add MCP credential auth after clients/tests migrate.
- **Validation evidence:** `check:architecture`; `typecheck`; unit 12 targeted (227 full); Compose-network integration `auth`+`api-contract`+`wiki-api` 31 pass (includes CLI provisioning/revocation); fresh-stack migration 0013 applied with RLS checks.
- **Follow-ups:** Commit locally; do not push without approval.

## 2026-12-29 — STORY-0006 scoped authorization

- **Scope:** `migrations/0014_credential_scopes.sql`, `packages/identity`, `apps/api/src/{auth,contract,controls,routes/*}.ts`, `apps/worker/src/identity-cli.ts`, tests, ADR/docs/state.
- **Reviewer:** Same-session review against ADR 0002 Stage 2 and story acceptance criteria; independent model review not used.
- **Acceptance check:** migration 0014 adds scopes defaulting empty (fail closed); identity validates/dedupes/stores scopes and matches exact/wildcard actions; contract preHandler enforces declared action on every non-public route with standard 403 forbidden shape; handlers use request principal; CLI requires --scope; authorization control marked enforced with adjacent registration; existing header-fallback tests still pass; docs honest about dev fallback bypass and remaining user/role/ACL work.
- **Findings:** no blocking or high-severity defects found.
  - Low risk: dev header fallback bypasses scope checks by design in local/test config (same gated bypass as auth; production refuses); documented in README/ADR/PRD.
  - Low risk: empty/legacy credentials remain authenticated but denied all protected actions until reissued; intentional fail-closed behavior covered by integration test.
  - Remaining gap: users/roles/effective permission-set/ACL models, audit enforcement, MCP credential auth.
- **Validation evidence:** migration 0014 applied (14/14); check:architecture; typecheck; targeted unit 20 pass; full `pnpm verify` 228 unit tests pass; Compose-network integration `auth`+`api-contract`+`wiki-api` 32 pass and `health`+`rate-limit`+`tenant-isolation` 39 pass.
- **Follow-ups:** Commit locally; do not push without approval. Next likely MCP credential auth or full role/ACL permission model.

## 2026-12-29 — STORY-0007 MCP credential authentication and tool scopes

- **Scope:** `apps/mcp/src/{main,auth}.ts`, `apps/mcp/package.json`, `packages/shared/src/config.ts`, `infrastructure/ci/check-architecture.ts`, `pnpm-lock.yaml`, tests, examples env flag, `.env.example`, README/docs/ADR/story/state/metrics/review.
- **Reviewer:** Same-session review against ADR 0002 Stage 3 and story acceptance criteria; independent model review not used.
- **Acceptance check:** `WIKERN_AGENT_TOKEN` is role-`mcp` only and trimmed/ignored when empty; startup authenticates inside `withTenant` via token tenant prefix and refuses malformed/unknown/expired/revoked tokens without echoing them; credential supplies tenant/agent and rejects conflicting `--tenant`/`--agent-id`; all nine MCP tools map to the HTTP action vocabulary with exact/wildcard/global matching; output denies out-of-scope tools with `forbidden`; every tool call re-authenticates/checks scopes so revocation stops a running server; `--tenant` requires `ALLOW_HEADER_TENANT=true` (refused in production); `mcp -> identity` edge is acyclic; docs honest about the gated dev fallback and remaining user/role/ACL work.
- **Findings:** No blocking or high-severity defects found.
  - Low risk: each tool call now uses two tenant transactions (re-auth check plus operation), as specified so revocation takes effect; acceptable for stdio tool cadence.
  - Low risk: dev `--tenant` fallback bypasses scope checks locally by design, matching the HTTP header fallback and refused in production.
  - Note: max-length/expiry edge cases are delegated to `@wikern/identity` and covered there; `WIKERN_AGENT_TOKEN` appears in process env as expected and is never logged or echoed in errors.
- **Validation evidence:** `pnpm verify` passed (architecture check, typecheck, 236 unit tests, 0 failures); Compose-network integration `mcp-auth` 4/4 pass; `wiki-loop` + `mcp-official-client` + `auth` 7/7 pass.
- **Follow-ups:** Commit locally; do not push without approval. Next options: user/role/effective permission-set model, product roadmap scoping, or credential rotation/admin API.

## 2026-12-29 — STORY-0008 users, roles, and effective permission sets

- **Scope:** `migrations/0015_roles_effective_permissions.sql`, `packages/identity/src/{index,internal/{validation,scopes,authorization,roles,permissions,credentials}}.ts`, `apps/api/src/{auth,contract}.ts`, `apps/mcp/src/auth.ts`, `apps/worker/src/identity-cli.ts`, root/worker manifests, unit/integration tests, README/PRD/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PROJECT_CONTEXT/ADR/runbooks/STORY-0008/`.ai`.
- **Reviewer:** Same-session review against ADR 0003 approval defaults and STORY-0008 acceptance criteria; independent model review not used.
- **Acceptance check:** migration 0015 adds all six tenant tables with forced RLS/tenant-only policies and composite tenant FKs; `@wikern/identity` validates/dedupes scopes, creates/lists users/roles, assigns roles idempotently, bumps tenant epoch in the same transaction as permission mutations, audits each mutation, and resolves effective sets (no-role agent credential-only; with-role agent role-union ∩ credential scopes; user role-union; empty grants fail closed; wildcard evaluation via `allowsAction`); resolution verifies principal existence in tenant and fails closed; HTTP/MCP consume effective sets and preserve 401/403, MCP unauthenticated/forbidden, dev fallback, and per-call re-resolution; CLI adds role:create/role:assign/user:create with RLS-respecting pool; role/credential changes propagate next call; docs honest about deferred login/sessions, role admin API/UI, per-resource ACLs, and permission caching.
- **Findings:** No blocking or high-severity defects found.
  - Low risk: each HTTP request/MCP tool call adds role/scope/epoch queries and an agent-existence check; acceptable at current scale and intentionally uncached for immediate propagation. Credential scopes are passed from the authenticated credential at the seam rather than re-read by `resolveEffectivePermissionSet`.
  - Low risk: `setRoleScopes` exists as an identity seam for atomic role changes (covered by tests) but has no CLI command or admin API, matching ADR 0003's listed commands.
  - Behavioral note: user creation is audited but does not bump `authorization_epoch` because it grants no permissions; idempotent role re-assignments and repeated credential revocations do not re-bump/re-audit. Documented in STORY-0008/ADR 0003 evidence.
  - Remaining gaps: user login/sessions/OIDC, role hierarchy inheritance, role admin API/UI, per-resource ACLs/classification filters, permission caching/materialized projections/projection fencing, `UnitOfWork` widening, credential rotation/admin API, removing the gated dev fallback; runbooks stay labeled NOT reachable accordingly.
- **Validation evidence:** migration 0015 applied (15/15); `pnpm verify` passed (architecture check, typecheck, 239 unit tests, 0 failures); Compose-network integration `auth`+`roles`+`mcp-auth`+`api-contract`+`wiki-loop`+`mcp-official-client`+`tenant-isolation`+`health`+`rate-limit` 80/80 pass. Full `pnpm test:integration` not run (`minio/mc` image unavailable; `local-environment` needs Docker CLI in test container).
- **Follow-ups:** Commit locally; do not push without approval. Keep API/MCP private until full identity lands; scope login/sessions/ACLs/admin UI/caching as separate future work.

## 2026-12-30 — STORY-0009 user password authentication and tenant-scoped sessions

- **Scope:** `migrations/0016_user_auth_sessions.sql`, `packages/identity/src/{index,internal/{validation,roles,user-auth}}.ts`, `packages/wiki/src/{index,internal/loop}.ts`, `apps/api/src/{auth,contract,rate-limit,main,routes/{auth,wiki}}.ts`, `apps/worker/src/identity-cli.ts`, root/worker manifests, unit/integration tests, README/PRD/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PROJECT_CONTEXT/ADR 0002-0004/runbooks/STORY-0009/`.ai`.
- **Reviewer:** Same-session review against ADR 0004 approval defaults and STORY-0009 acceptance criteria; independent model review not used.
- **Acceptance check:** migration 0016 adds canonical email + per-tenant partial unique index and forced-RLS `user_password`/`user_session` with composite tenant FKs; `@wikern/identity` owns scrypt password hashing/verification (parameter bounds, timing-safe compare, uniform dummy path), opaque session tokens stored only as SHA-256 digests, session create/authenticate/revoke/revoke-all, same-transaction session revocation and audit on password change, and email-aware user creation/audit; login/logout routes declare full contracts (`public`/`not-required` with IP-keyed auth bucket; session/`authenticated`/`natural`), never replay-store tokens, keep standard error shapes, return uniform 401 failures, deny agent logout with 403, and audit `user.logout`; `apps/api/src/auth.ts` dispatches by token prefix, resolves user role-union permissions per request/no cache, preserves header-conflict/expiry/revocation/dev-fallback behavior; user wiki writes attribute `human`/audit `user` while agent attribution stays unchanged; CLI reads passwords only from stdin and adds `user:set-password`; MCP remains agent-only; docs/runbooks/state updated honestly.
- **Findings:** No blocking or high-severity defects found.
  - Fixed during review/tests: session revocation SQL now includes explicit `tenant_id` predicates (fixing an unused-parameter SQL error); login maps schema-valid-but-non-RFC-4122 UUIDs to standard `400 invalid_request` instead of a 500; logout maps a concurrently missing session to `401`; scrypt verification occurs inside the tenant transaction (bounded by the IP auth rate limit; acceptable at preview scale).
  - Low risk / intentional tradeoffs: fixed 12h bearer sessions with no refresh; same email may exist in different tenants by design; email-less/password-less users fail login closed; auth rate limiting keys on peer IP (`x-forwarded-for` trust is deployment-dependent and not configured here); dummy scrypt plus real scrypt verify cost is deliberately bounded by 10/min auth bucket.
  - Remaining non-goals: OIDC/SSO, MFA/email verification/password reset, self-registration, browser cookies/CSRF/UI, MCP user sessions, role/credential admin API/UI, per-resource ACLs/classification filters, role hierarchy, permission caching/projections, credential rotation, removing gated dev fallback; runbooks stay labeled NOT reachable for the separate Permission Service/projection work.
- **Validation evidence:** migration 0016 applied (16/16); `pnpm verify` passed (architecture check 27 tables with forced RLS/policies, typecheck, 247 unit tests, 0 failures); Compose-network integration `user-auth`+`auth`+`roles`+`api-contract`+`wiki-api`+`wiki-loop`+`rate-limit`+`mcp-auth`+`tenant-isolation` 70/70 pass. Full `pnpm test:integration` not run (`minio/mc` image unavailable; `local-environment` needs Docker CLI in test container).
- **Follow-ups:** Commit locally; do not push without approval. Next work needs separate scoping/approval (OIDC/SSO, password reset/MFA, browser UI/session transport, admin APIs, ACLs, permission caching, or product roadmap).


## 2026-12-30 — STORY-0010 local identity administration lifecycle

- **Scope:** `packages/identity/src/{index,internal/roles}.ts`, `apps/worker/src/identity-cli.ts`, root/worker manifests, `tests/integration/roles.test.ts`, `tests/unit/user-auth.test.ts`, README/PRD/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PROJECT_CONTEXT/ADR 0003/stories/STORY-0010/`.ai`.
- **Reviewer:** Same-session review against STORY-0010 acceptance criteria and ADR 0003 constraints; independent model review not used.
- **Acceptance check:** `removeRoleFromAgent`/`removeRoleFromUser` validate UUIDs and principal/role existence in the caller's tenant, delete inside `withTenant` with explicit `tenant_id` predicates, bump the epoch and audit only when a row is removed, and return `false` without epoch/audit on repeated removal; `setRoleScopes` preserves atomic replace + epoch bump + audit and returns normalized scopes; CLI adds the four commands/scripts and list output includes tenant roles/users/epoch without password hashes or tokens; no migration, dependency, env var, package edge, or admin API/UI/security-model change; docs/state honest.
- **Findings:** No blocking or high-severity defects found.
  - Fixed during validation: pre-existing `tests/unit/user-auth.test.ts` tampered-hash assertion could be a no-op when the generated hash ended in `A`; now deterministically replaces the last character with a different one.
  - Low risk: `role:unassign` with a valid role and principal that has no assignment returns `removed: false` and the unchanged epoch; invalid role/principal still fails with the identity not-found errors, consistent with assignment behavior.
  - Behavioral note: removing an agent's last role restores credential-scope-only permissions per ADR 0003; covered by assertion and documented.
- **Validation evidence:** `pnpm verify` passed (architecture check, typecheck, 247 unit tests, 0 failures); Compose-network integration `roles`+`auth`+`user-auth`+`mcp-auth` 21/21 pass; expanded 9-suite targeted run 71/71 pass. No migration applied (none added). Full `pnpm test:integration` not run (`minio/mc` image unavailable; `local-environment` needs Docker CLI in test container).
- **Follow-ups:** Commit locally; do not push without approval. Role/credential admin HTTP API/UI would need a separate Track C decision/ADR.


## 2026-12-30 — STORY-0011 identity inspection and admin session revocation CLI

- **Scope:** `packages/identity/src/{index,internal/{credentials,user-auth}}.ts`, `apps/worker/src/identity-cli.ts`, root/worker manifests, `tests/integration/{auth,user-auth}.test.ts`, README/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PRD/PROJECT_CONTEXT/ADR 0002–0004/adr index/stories/STORY-0011/`.ai`.
- **Reviewer:** Same-session review against STORY-0011 acceptance criteria and ADR 0002/0003/0004 constraints; independent model review not used.
- **Acceptance check:** `listAgents`/`listCredentials` query explicit metadata columns ordered deterministically inside `withTenant` and return no token hash/plaintext; `listUserSessions` validates tenant user existence (missing/cross-tenant -> `UserNotFoundError`) and returns metadata only; CLI adds `agent:list`/`credential:list`/`user:session:list`/`user:session:revoke` with scripts; revoke-all uses existing idempotent `revokeUserSessions`, audits `user.sessions_revoked` only when rows revoked, never changes password or bumps authorization epoch; no schema/dependency/edge/HTTP/MCP contract changes.
- **Findings:** No blocking or high-severity defects found.
  - Low risk: `user:session:revoke` validates user existence by calling `listUserSessions` before revoking (extra SELECT in same tenant transaction) so typos/cross-tenant ids fail closed rather than silently reporting 0.
  - Behavioral note: single-session admin revocation is intentionally not exposed; `revokeUserSession` audits as user logout and remains for HTTP logout only. Credential rotation and role assignment listing remain deferred.
- **Validation evidence:** `pnpm verify` passed (architecture check, typecheck, 247 unit tests, 0 failures); Compose-network `auth`+`user-auth` 12/12; expanded 9-suite run 73/73. No migration applied.
- **Follow-ups:** Commit locally; do not push without approval.


## 2026-12-30 — STORY-0014 role deletion CLI

- **Scope:** `packages/identity/src/internal/roles.ts` (`deleteRole`, `RoleInUseError`), `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts` (`role:delete`), root/worker scripts, `tests/integration/roles.test.ts`, README/docs/story/state/metrics.
- **Reviewer:** Same-session review against ADR 0003 and story acceptance criteria; independent model review not used.
- **Acceptance check:** Deletion locks tenant role row, returns false without mutation/epoch/audit for absent/cross-tenant roles, refuses assigned roles with agent/user counts before touching scopes, deletes unassigned role/scopes with one epoch bump + `role.deleted` audit; CLI emits `{tenantId, roleId, deleted, authorizationEpoch}` and exits non-zero with counts message when refused; tests cover direct/CLI refusal, invalid UUID, cross-tenant non-mutation, idempotent delete + audit-once, name reuse, and unassign-then-delete; no schema/dependency/env/edge/HTTP/MCP change.
- **Findings:** No blocking or high-severity defects found.
  - Behavior note: an earlier draft placeholder in tests was replaced with real cross-tenant direct deletion coverage; test suite `roles` 7/7 and expanded 9-suite 76/76 passed.
  - Security note: refusing assigned roles prevents implicit effective-permission widening for agents whose last role would otherwise disappear; explicit unassignment retains existing documented ADR 0003 semantics.
  - Low risk: concurrent assign/delete races are serialized via role-row `FOR UPDATE`.
- **Validation evidence:** `pnpm verify` passed (architecture check, typecheck, 247 unit tests, 0 failures); Compose-network `roles` 7/7 and expanded 9-suite 76/76 passed; full `pnpm test:integration` not run (existing `minio/mc` and Docker-CLI-in-container limitations).
- **Follow-ups:** Committed locally; do not push without approval.

## 2026-12-30 — STORY-0013 credential rotation CLI

- **Scope:** `packages/identity/src/internal/credentials.ts` (`rotateCredential`, `CredentialNotActiveError`, types), `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts` (`credential:rotate`), root/worker scripts, `tests/integration/auth.test.ts`, README/docs/story/state/metrics.
- **Reviewer:** Same-session review against ADR 0002 and story acceptance criteria; independent model review not used.
- **Acceptance check:** Rotation locks tenant-scoped target with `FOR UPDATE`, rejects unknown/cross-tenant/revoked targets without side effects, issues replacement and revokes old in one `withTenant` transaction preserving existing validate/audit/epoch behavior; CLI prints new token once and omits old token/hashes; tests cover direct/CLI/HTTP acceptance and denial, scope/expiry/label updates, epoch +2 bump, audit entries, listings, validation, revoked/cross-tenant rejection, no token/hash leakage, and re-rotation rejection; no schema/dependency/env/edge/HTTP/MCP change.
- **Findings:** No blocking or high-severity defects found.
  - Behavior note: rotation bumps `authorization_epoch` twice (once for issue, once for revoke) by composing existing operations; monotonic and safe, documented in story.
  - Low risk: expired-but-unrevoked credentials can be rotated (replacement issued while old revoked); intentional so operators can replace expired tokens.
  - Test note: initial test asserted rejection when rotating the newly active credential; corrected to target the revoked previous credential. `auth` integration 6/6 and expanded 9-suite 75/75 passed.
- **Validation evidence:** `pnpm verify` passed (architecture check, typecheck, 247 unit tests, 0 failures); Compose-network `auth` 6/6 and expanded 9-suite 75/75 passed; full `pnpm test:integration` not run (existing `minio/mc` and Docker-CLI-in-container limitations).
- **Follow-ups:** Committed locally; do not push without approval.

## 2026-12-30 — STORY-0012 role assignment inspection CLI

- **Scope:** `packages/identity/src/{index,internal/roles}.ts`, `apps/worker/src/identity-cli.ts`, root/worker manifests, `tests/integration/roles.test.ts`, README/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PRD/PROJECT_CONTEXT/ADR 0003/adr index/stories/STORY-0012/`.ai`.
- **Reviewer:** Same-session review against STORY-0012 acceptance criteria and ADR 0003 constraints; independent model review not used.
- **Acceptance check:** `listRoleAssignments` returns tenant-scoped agent/user assignments with role names, timestamps, and assignedBy; joins include tenant equality and run inside `withTenant` under forced tenant RLS; deterministic ordering by assignedAt/roleId/principalType/principalId; CLI `role:assignment:list --tenant` plus scripts outputs metadata and authorization epoch; no secrets/schema/edges/HTTP/MCP changes; docs/state updated.
- **Findings:** No blocking or high-severity defects found.
  - Low risk: listing performs two SELECTs (agent_role and user_role joined to role) and merges/sorts in memory; acceptable for operator CLI scale and intentionally uncached.
  - Behavioral note: `assignedBy` currently records `'system'` for CLI/system assignments; listing surfaces it as stored without interpretation.
- **Validation evidence:** `pnpm verify` passed (architecture check, typecheck, 247 unit tests, 0 failures); Compose-network `roles` 6/6; expanded 9-suite run 74/74. No migration applied.
- **Follow-ups:** Commit locally; do not push without approval.
