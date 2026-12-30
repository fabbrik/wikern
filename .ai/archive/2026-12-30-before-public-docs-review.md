# Task history before the public documentation review

# Current Task

- **Task ID:** 2026-12-30-story-0014-role-deletion-cli
- **Title:** Role deletion CLI (STORY-0014 within ADR 0003)
- **Status:** Completed, validated, and committed locally on `main` as `c8f785d`; not pushed (push requires explicit approval)
- **Track:** B — Feature
- **Workflow:** `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0014-role-deletion-cli.md`
- **ADR:** none required; guarded local lifecycle completion within accepted ADR 0003
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/CODE_MAP.md`, `docs/TEST_STRATEGY.md`, ADR 0003, STORY-0008/0010/0012), L2 (`packages/identity/src/internal/roles.ts`, `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts`, `tests/integration/roles.test.ts`, manifests).

## Deliverables

- `packages/identity/src/internal/roles.ts` + `src/index.ts`: `deleteRole(uow, roleId)` and `RoleInUseError`; locked tenant-scoped lookup, assignment-count refusal, idempotent false for absent/cross-tenant roles, guarded deletion of scopes/role with one epoch bump and `role.deleted` audit.
- `apps/worker/src/identity-cli.ts` + root/worker `package.json`: `role:delete --tenant --role` with root/worker scripts outputting `{tenantId, roleId, deleted, authorizationEpoch}`.
- `tests/integration/roles.test.ts`: test covering assigned refusal with counts/audit/epoch invariants, invalid UUID, cross-tenant non-mutation, CLI refusal/idempotent deletion/audit-once/name reuse, and unassign-then-delete.
- Docs/state: README, ARCHITECTURE, CODE_MAP, TEST_STRATEGY, PRD, PROJECT_CONTEXT, ADR 0003/index, stories index, STORY-0014, `.ai/{STATE,REVIEW,METRICS,CURRENT_TASK}.md`.

## Validation

- `pnpm verify`: architecture check, typecheck, **247 unit tests passed, 0 failed**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `roles` **7/7 passed**; expanded 9-suite targeted run **76/76 passed**.
- No new migration/dependency/env/package edge; full `pnpm test:integration` not run (unavailable `minio/mc` image; `local-environment` requires Docker CLI inside test container).

## Remaining work / next action

- Obtain explicit maintainer approval before pushing STORY-0013/STORY-0014 (`git push origin main`).
- Next candidates need scoping/approval: conflict/stale detection (Track C ADR), OIDC/SSO, password reset/MFA, browser UI/cookie sessions, MCP user sessions, role/credential admin HTTP API/UI (Track C decision), per-resource ACLs, permission caching/projection fencing, user/agent deletion/disable, or product roadmap work (maintenance workflows, connectors).

# Project State

## Snapshot

- **Repo:** `/Volumes/AI/dev/wikern`, branch `main`.
- **Last pushed baseline:** `bcb92e8` (STORY-0012; prior pushed `5a21f1b` STORY-0011, `6c8482e` STORY-0010, `d38f5da` STORY-0009, `b2e23bb` ADR 0004 planning draft, `46479ef` STORY-0008, `4e2c059` STORY-0007, `9f94fc9` STORY-0006, `3074d67` bearer auth, `3611671` rename, `813203a` framework; feature baseline `4ba7d64`). Do not push further without explicit approval.
- **Framework installation:** completed and committed/pushed with setup (`813203a`).
- **Latest slice (committed locally on `main`, not pushed):** STORY-0014 (`c8f785d`) — role deletion CLI — guarded tenant-scoped `deleteRole` (refuses assigned roles with counts, idempotent false when absent/cross-tenant, one epoch bump and `role.deleted` audit on deletion), `RoleInUseError`, worker CLI `role:delete`, integration coverage for refusal/idempotency/isolation/audit/name-reuse/unassign-then-delete. Prior local commit STORY-0013 (`00f8354`).
- **Current stage (implemented, validated):** STORY-0014 completed within ADR 0003; STORY-0013 (credential rotation CLI) and STORY-0012 and earlier are complete (STORY-0013/0014 committed locally, STORY-0012 pushed). Full HTTP user login/sessions and local CLI identity administration/inspection/rotation exist; MCP remains agent-credential-only. OIDC/SSO, password reset/MFA, browser cookie/UI, role/credential admin HTTP API/UI, per-resource ACLs, user/agent deletion/disable, and permission caching remain future work.
- **Current capabilities:** wiki loop + stdio MCP server with agent credential auth and per-tool effective-permission checks + full HTTP wiki loop/read/list/history/traversal endpoints + HTTP agent bearer auth and user password login/opaque session auth with effective-permission authorization (admin-provisioned users/roles/assignments, CLI role scope updates/unassignment/guarded deletion/listing/assignment-listing, metadata-only agent/credential/session inspection, atomic CLI credential rotation, admin session revocation, tenant authorization epoch, 12h sessions) + deterministic source provenance/retrieval receipts + examples (LangGraph/Google ADK); preview limits remain (no bundled LLM/embedding provider, web is config check only, dev `ALLOW_HEADER_TENANT` fallbacks bypass permissions locally; OIDC/SSO, MCP user sessions, admin HTTP API/UI, per-resource ACLs, permission caches future).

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
- Local Compose data stack recreated under project `wikern` with a fresh volume; prior-prefixed volumes/containers were preserved/stopped, not deleted. No git history rewrite performed.

## Validation (project rename)

- `pnpm install --frozen-lockfile` passed with renamed workspace packages.
- `pnpm run check:architecture` passed (16 modules; 19 migration tables RLS-enabled/forced/policied).
- `pnpm run typecheck` passed.
- `pnpm test` — 224 unit tests passed (0 failed).
- Fresh `wikern` Postgres/Valkey stack: all 13 migrations applied; Compose-network integration `tests/integration/api-contract.test.ts tests/integration/wiki-api.test.ts` — 28 passed, 0 failed.
- Full integration suite not run (minio/mc pull unavailable).

## Decisions made (2026-12-29 STORY-0005 agent bearer auth)

- Accepted ADR 0002 Stage 1 with recommended defaults: opaque tenant-bound `wikern_v1_<tenant-uuid>_<43-char-secret>` bearer tokens, SHA-256 digest stored in `agent_credential` with forced RLS; tenant prefix opens `withTenant` before lookup so request path keeps RLS without any unscoped credential table.
- `@wikern/identity` owns `agent` + `agent_credential` (migration 0013) and implements create/issue/authenticate/revoke with audit entries (`agent.created`, `credential.issued`, `credential.revoked`) in the same transaction.
- `apps/api/src/auth.ts` `resolvePrincipal` enforces bearer auth before the gated `ALLOW_HEADER_TENANT` dev fallback; rejects malformed/unknown/revoked/expired tokens and conflicting tenant headers with the standard 401; `CONTROL_STATUS.auth.enforced=true` and `registerEnforcement('auth')` adjacent to resolver.
- Wiki writes pass authenticated agent id as `agentId` so page authors reflect the real agent; reads use principal tenant.
- CLI `pnpm identity:issue` / `pnpm identity:revoke` in `apps/worker/src/identity-cli.ts` uses worker-role env config but connects with RLS-respecting `DATABASE_URL` inside `withTenant`; token printed once. Edges added: `api -> identity`, `worker -> identity`.
- Deliberate follow-ups: authorization/scopes still unenforced (Story 3.2), MCP credential auth still pending; `ALLOW_HEADER_TENANT` remains dev/test-only.

## Validation (STORY-0005)

- `pnpm run check:architecture` passed (16 modules, 19 migration tables RLS-enabled/forced/policied).
- `pnpm run typecheck` passed.
- Unit: `node --test tests/unit/wiki-api.test.ts tests/unit/identity-credentials.test.ts` — 12 passed, 0 failed.
- Compose-network integration: `tests/integration/auth.test.ts tests/integration/api-contract.test.ts tests/integration/wiki-api.test.ts` — 31 passed, 0 failed.
- `pnpm verify` — architecture check passed, typecheck passed, 227 unit tests passed (0 failed).
- Additional Compose-network suites passed after rename: `health`, `rate-limit`, `tenant-isolation`, `audit-ledger` (65) and `outbox`, `retention`, `usage`, `wiki-loop`, `mcp-official-client` (58).
- Fresh `wikern` Postgres/Valkey stack migration applied all 13 migrations; full `pnpm test:integration` not run (minio/mc image unavailable; local-environment needs Docker CLI in test container).

## Decisions made (2026-12-29 STORY-0006 scoped authorization)

- Added migration 0014 `scopes text[] NOT NULL DEFAULT '{}'` to `agent_credential`; existing credentials fail closed until reissued.
- `@wikern/identity` requires non-empty validated scopes on issuance (deduped), stores/returns scopes through authentication/revocation, and exposes `allowsAction` for exact actions, `*`, and `prefix.*` wildcards.
- `registerEndpoint` preHandler now authenticates + authorizes every non-public route against the contract's `authorization.action`; denied scope returns standard `403 forbidden`; `request.wikernPrincipal` is stored for handlers; route modules call `attachAuthPool`.
- Handlers read `requirePrincipal(request)` rather than re-resolving; protected contracts document 403; CLI `identity:issue` requires comma-separated `--scope`.
- `CONTROL_STATUS.authorization.enforced=true` with `registerEnforcement('authorization')` in `auth.ts`; gated dev header fallback still bypasses credential scope checks locally; full users/roles/ACL permission sets remain future work.

## Validation (STORY-0006)

- Migration 0014 applied to local `wikern` DB (14/14 total).
- `pnpm run check:architecture` passed; `pnpm run typecheck` passed.
- Unit: `node --test tests/unit/identity-credentials.test.ts tests/unit/control-enforcement.test.ts tests/unit/wiki-api.test.ts` — 20 passed, 0 failed; full `pnpm verify` — 228 unit tests passed (0 failed).
- Compose-network integration: `auth` + `api-contract` + `wiki-api` — 32 passed, 0 failed (scope allow/deny/wildcards/legacy fail-closed/CLI scopes); `health` + `rate-limit` + `tenant-isolation` — 39 passed, 0 failed.
- Full `pnpm test:integration` not run (minio/mc image unavailable; local-environment needs Docker CLI in test container).

## Decisions made (2026-12-29 STORY-0007 MCP credential auth)

- Added optional `WIKERN_AGENT_TOKEN` to `Config` for role `mcp` only (trimmed; empty/whitespace ignored); no other role exposes it, and production still refuses `ALLOW_HEADER_TENANT=true`.
- `apps/mcp/src/auth.ts` maps every implemented MCP tool to its HTTP action (`wiki.source.ingest`, `wiki.source.apply`, `wiki.query`, `wiki.discovery.save`, `wiki.page.list`, `wiki.page.read`, `wiki.version.read`, `wiki.source.list`, `wiki.receipt.read`), resolves startup auth inside `withTenant` using the token's tenant prefix, and wraps SQL operations so every call re-authenticates and checks scopes before touching data.
- `apps/mcp/src/main.ts`: credential mode derives tenant/agent from the token and rejects `--tenant`/`--agent-id`; dev mode requires `ALLOW_HEADER_TENANT=true` plus `--tenant`; all startup failures exit non-zero without echoing tokens. `apps/mcp` now depends on `@wikern/identity` (deliberate `mcp -> identity` edge).
- Denied tools return a `forbidden` tool error; mid-session revocation/expiry returns `unauthenticated` and stops later calls. Existing MCP tests/examples explicitly opt into `ALLOW_HEADER_TENANT=true` for their dev `--tenant` launches.

## Validation (STORY-0007)

- `pnpm install --offline` updated workspace link for `@wikern/identity` in `apps/mcp`; lockfile updated.
- `pnpm run check:architecture` passed; `pnpm run typecheck` passed.
- Unit targeted: `node --test tests/unit/mcp-auth.test.ts tests/unit/config.test.ts tests/unit/mcp-protocol.test.ts` passed; full `pnpm verify` — **236 unit tests passed (0 failed)**.
- Compose-network integration: `tests/integration/mcp-auth.test.ts` — 4 passed, 0 failed; `wiki-loop` + `mcp-official-client` + `auth` — 7 passed, 0 failed.
- Full `pnpm test:integration` not run (`minio/mc` image unavailable; `local-environment` needs Docker CLI in test container).

## Decisions made (2026-12-29 ADR 0003 / STORY-0008 planning draft)

- Drafted `docs/adr/0003-users-roles-effective-permissions.md` as **Proposed** (requires explicit human approval before Track C implementation) and `docs/stories/STORY-0008-users-roles-effective-permissions.md` as Draft (blocked on ADR approval). No code, migrations, tests, or behavior changed.
- Proposed model: migration `0015` adds tenant-scoped forced-RLS `app_user`, `role`, `role_scope`, `agent_role`, `user_role`, and one-row-per-tenant `authorization_epoch`; `@wikern/identity` remains sole writer with scope validation, same-transaction epoch bump, and audit events.
- Proposed effective-decision semantics: agent with no role assignments keeps credential-scope behavior; agent with roles requires both role-union and credential scopes (intersection); users use role-union; empty grants fail closed; wildcards evaluated with `allowsAction`; resolution inside the existing request/call transaction returns `authorizationEpoch`, fails closed, no caching/fallback.
- Proposed CLI additions: `identity:role:create`, `identity:role:assign`, `identity:user:create` (no login/sessions, no seeded roles, no per-resource ACLs, no `UnitOfWork` widening yet).
- Open approval questions recorded in ADR 0003: agent semantics, user scope of first slice, built-in roles, epoch granularity, ACL deferral.

## Decisions made (2026-12-29 STORY-0008 implementation)

- Maintainer approved ADR 0003 via "proceed" with recommended defaults: agent with no role assignments uses credential scopes alone; agent with role assignments requires role-union ∩ credential scopes; user uses role union; admin-provisioned users without login/sessions; no seeded roles; one tenant `authorization_epoch`; action-level tenant permissions, per-resource ACLs deferred.
- Migration `0015_roles_effective_permissions.sql` adds forced-RLS `app_user`, `role`, `role_scope`, `agent_role`, `user_role`, and `authorization_epoch` (one row per tenant), plus `agent` unique `(tenant_id, id)` for composite tenant FKs. Applied locally (15/15 migrations).
- `@wikern/identity` now exposes role/user CRUD, role scope replacement, role assignment, authorization epoch read/bump, and `resolveEffectivePermissionSet`; shared validation/scope helpers moved to internal modules (`validation.ts`, `scopes.ts`, `authorization.ts`, `roles.ts`, `permissions.ts`). Permission mutations bump the epoch and audit in the same transaction; idempotent re-assignments and already-revoked revocations do not re-bump/audit; `createUser`/`createAgent` audit without an epoch bump because they grant no permissions.
- Resolution verifies the agent/user exists in the caller's tenant and fails closed on lookup errors; HTTP/MCP resolve inside the existing auth transaction and re-resolve per MCP call/HTTP request with no cache. `authorizationEpoch` is returned on resolved sets and exposed on HTTP/MCP credential auth state. Errors keep `401 unauthenticated` / `403 forbidden` / MCP equivalents; dev fallback semantics and production refusal unchanged.
- Worker CLI adds `identity:role:create`, `identity:role:assign` (exactly one of `--agent-id`/`--user-id`), and `identity:user:create`; root/worker scripts updated, existing `issue`/`revoke` unchanged.
- Documentation updated honestly: README/PRD/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PROJECT_CONTEXT, ADR 0002/0003 + index, permission runbooks/index (still NOT reachable with partial-state notes), STORY-0008. User login/sessions, role admin API/UI, per-resource ACLs, role hierarchies, permission caching/projection fencing, and `UnitOfWork` widening remain planned.

## Validation (STORY-0008)

- `pnpm verify` passed: architecture check (25 migration tables tenant-scoped/forced RLS/policied), typecheck, **239 unit tests passed (0 failed)**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `auth` + `roles` + `mcp-auth` + `api-contract` + `wiki-loop` + `mcp-official-client` + `tenant-isolation` + `health` + `rate-limit` — **80 passed, 0 failed**.
- Full `pnpm test:integration` not run: `minio/mc` image unavailable and `local-environment` requires Docker CLI in test container.

## Decisions made (2026-12-30 ADR 0004 / STORY-0009 planning draft)

- Drafted `docs/adr/0004-user-authentication-sessions.md` as **Proposed** (requires explicit human approval before Track C implementation) and `docs/stories/STORY-0009-user-authentication-sessions.md` as Draft (blocked on ADR approval). No code, migrations, tests, or behavior changed.
- Proposed migration `0016`: nullable canonical `app_user.email` with per-tenant partial unique index, `user_password` (encoded `crypto.scrypt` verifier, composite tenant FK), and `user_session` (SHA-256 token hash, fixed 12h expiry, revocation, forced RLS/tenant policy).
- Proposed session/auth model: opaque `wikern_usr_v1_<tenant-uuid>_<secret>` bearer tokens resolved via `withTenant` before hash lookup; user sessions resolve existing user role-union effective permissions per request (no cache; no epoch bump for session mutations); login `POST /api/v1/auth/login` public with uniform 401/dummy scrypt, dedicated IP-keyed auth rate bucket; logout requires user session; new contract modes `idempotency: 'not-required'` (login, no replay storage of secrets) and `authorization: 'authenticated'` (logout); MCP remains agent-credential-only.
- Proposed provisioning: keep `identity:user:create --name`, optional `--email` + `--password-stdin` together; add `identity:user:set-password --password-stdin` revoking all user sessions. Human-authored wiki writes attribute `author_type: 'human'` / audit actor `user`.
- Open approval questions recorded in ADR 0004: local password first vs OIDC, bearer sessions vs cookies + lifetime, tenant-scoped email/login body, CLI provisioning flags, contract/attribution scope.

## Decisions made (2026-12-30 STORY-0009 implementation)

- Maintainer approved ADR 0004 with all five recommended defaults; implemented local password auth for admin-provisioned users, fixed 12h opaque `wikern_usr_v1_<tenant-uuid>_<secret>` bearer sessions (SHA-256 digest only), HTTP login/logout, IP-keyed `auth` rate bucket (10/60s), contract `'not-required'`/`'authenticated'` modes, role-union user permissions, and human wiki attribution.
- Migration `0016_user_auth_sessions.sql` adds nullable canonical `app_user.email` with per-tenant partial unique index, `user_password`, `user_session` with composite tenant FKs/checks/indexes and forced tenant-only RLS; applied locally (16/16 migrations, total 16).
- Identity password hashes use Node `crypto.scrypt` encoded parameters/salt + bounds-checked parser + `timingSafeEqual`; unknown tenant/email/no-password/wrong-password all execute dummy scrypt and return uniform `401 unauthenticated`. Password set/change revokes all active sessions in the same transaction and audits without secrets; session mutations do not bump `authorization_epoch`.
- Logout semantics: identity `revokeUserSession` is idempotent without duplicate audit; over HTTP a revoked/expired token fails auth with `401 unauthenticated`; agent credentials receive `403 forbidden`. Login does not store responses in idempotency storage.
- CLI keeps `user:create --tenant --name`; optional `--email` + `--password-stdin` must be supplied together; adds `user:set-password --tenant --user-id --password-stdin`; passwords are stdin-only (TTY rejected, one trailing newline stripped), never argv/env/logs; root/worker scripts updated.
- Implementation fixes: explicit `tenant_id` predicates in session revocation SQL; schema-valid-but-non-RFC-4122 login tenant UUIDs map to `400 invalid_request`; concurrently missing logout session maps to `401`.
- Docs/runbooks/state updated honestly; OIDC/SSO, password reset/MFA, self-registration, browser cookie/CSRF UI, MCP user sessions, role admin API/UI, per-resource ACLs, role hierarchies, permission caching/projection fencing, `UnitOfWork` widening, credential rotation/admin API, and removing gated dev fallbacks remain unimplemented.

## Validation (STORY-0009)

- Migration `0016` applied locally via `pnpm db:migrate` (`applied: 1, total: 16`).
- `pnpm verify` passed: architecture check (16 modules, 27 migration tables tenant-scoped with forced RLS/policies), typecheck, **247 unit tests passed (0 failed)** (8 new `tests/unit/user-auth.test.ts`).
- Compose-network integration via `node:24-alpine` on `wikern_default`: `user-auth` + `auth` + `roles` + `api-contract` + `wiki-api` + `wiki-loop` + `rate-limit` + `mcp-auth` + `tenant-isolation` — **70 passed, 0 failed**.
- Full `pnpm test:integration` not run: `minio/mc` image unavailable and `local-environment` requires Docker CLI in test container.

## Decisions made (2026-12-30 STORY-0010 local identity administration lifecycle)

- Added `@wikern/identity` `removeRoleFromAgent`/`removeRoleFromUser`: validate agent/user and role existence in the caller's tenant, delete with explicit tenant predicates inside `withTenant`, bump `authorization_epoch` and audit `agent_role.unassigned`/`user_role.unassigned` only when a row is removed, and return `false` without epoch/audit on repeated removal.
- `setRoleScopes` keeps atomic replace + epoch bump + audit and now returns the normalized deduplicated scope list for CLI output.
- Worker CLI adds `role:set-scopes`, `role:unassign` (exactly one of `--agent-id`/`--user-id`), `role:list`, and `user:list`, with matching root/worker package scripts. Listings include the tenant authorization epoch and omit password hashes/tokens; no schema, dependency, env var, package edge, or HTTP/MCP surface changes.
- Fixed a pre-existing 1-in-64 flaky unit assertion in `tests/unit/user-auth.test.ts` by ensuring the tampered scrypt hash changes the final character (was a no-op when the hash ended in `A`).

## Validation (STORY-0010)

- `pnpm verify` passed: architecture check (16 modules, 27 migration tables with forced RLS/policies), typecheck, **247 unit tests passed (0 failed)**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `roles` + `auth` + `user-auth` + `mcp-auth` **21/21 passed**; expanded targeted run (`user-auth`, `auth`, `roles`, `api-contract`, `wiki-api`, `wiki-loop`, `rate-limit`, `mcp-auth`, `tenant-isolation`) **71/71 passed**.
- No migration was required or applied; full `pnpm test:integration` remains blocked by the `minio/mc` image and Docker-CLI-in-container `local-environment` limitations.

## Decisions made (2026-12-30 STORY-0011 identity inspection and admin session revocation CLI)

- Added `@wikern/identity` `listAgents`/`listCredentials` (explicit safe columns, ordered `created_at, id`, no token hashes) and `listUserSessions(uow, userId)` (validates tenant user existence; metadata only).
- Worker CLI adds `agent:list`, `credential:list`, `user:session:list`, and `user:session:revoke` with root/worker scripts. Session revoke validates the user in the tenant, uses existing idempotent `revokeUserSessions`, audits `user.sessions_revoked` only when rows are revoked, and does not alter passwords or bump `authorization_epoch`.
- No single-session admin revoke command: `revokeUserSession` remains scoped to HTTP logout audit semantics (`user.logout`). Credential rotation, role assignment listing, admin HTTP API/UI, and all prior deferred identity work remain unimplemented.

## Validation (STORY-0011)

- `pnpm verify` passed: architecture check, typecheck, **247 unit tests passed (0 failed)**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `auth` + `user-auth` **12/12 passed**; expanded 9-suite targeted run (`user-auth`, `auth`, `roles`, `api-contract`, `wiki-api`, `wiki-loop`, `rate-limit`, `mcp-auth`, `tenant-isolation`) **73/73 passed**.
- No migration added or applied; full `pnpm test:integration` remains blocked by the `minio/mc` image and Docker-CLI-in-container `local-environment` limitations.

## Decisions made (2026-12-30 STORY-0012 role assignment inspection CLI)

- Added `@wikern/identity` `listRoleAssignments` returning `RoleAssignmentListing` (role id/name, principal type/id, assignedAt/assignedBy, tenantId) from both `agent_role` and `user_role` joined to `role` with tenant equality, inside `withTenant` under forced RLS, sorted deterministically.
- Worker CLI adds `role:assignment:list --tenant` with root/worker scripts outputting tenant id, authorization epoch, and assignment metadata (no secrets); unassignment immediately removes rows from subsequent listings.
- No schema, dependency, edge, HTTP/MCP, or authorization-semantics changes.

## Validation (STORY-0012)

- `pnpm verify` passed: architecture check, typecheck, **247 unit tests passed (0 failed)**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `roles` **6/6 passed**; expanded 9-suite targeted run (**74/74 passed**).
- No migration added or applied; full `pnpm test:integration` remains blocked by the `minio/mc` image and Docker-CLI-in-container `local-environment` limitations.

## Decisions made (2026-12-30 STORY-0013 credential rotation CLI)

- Added `@wikern/identity` `rotateCredential(uow, credentialId, { label, scopes, expiresAt? })` plus `RotateCredentialInput`/`RotatedCredential` and `CredentialNotActiveError`. It validates the credential id, locks the tenant-scoped credential row with `FOR UPDATE`, rejects unknown/cross-tenant credentials (`CredentialNotFoundError`) and already-revoked targets (`CredentialNotActiveError`) without issuing, then calls existing `issueCredential` + `revokeCredential` in the same tenant transaction (preserving `credential.issued`/`credential.revoked` audit entries and monotonic epoch bumps; failure rolls back both).
- Worker CLI adds `credential:rotate --tenant --credential --label --scope [--expires-at]` with root/worker scripts, returning agent id, previous credential id/revocation timestamp, new credential metadata, authorization epoch, and the new token once. Old token plaintext and hashes are not printed or stored.
- No schema, dependency, env var, package edge, HTTP/MCP, or authorization-semantics change.

## Validation (STORY-0013)

- `pnpm verify` passed: architecture check (16 modules, 27 migration tables with forced RLS/policies), typecheck, **247 unit tests passed (0 failed)**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `auth` **6/6 passed**; expanded 9-suite targeted run (`user-auth`, `auth`, `roles`, `api-contract`, `wiki-api`, `wiki-loop`, `rate-limit`, `mcp-auth`, `tenant-isolation`) **75/75 passed**.
- No migration added or applied; full `pnpm test:integration` remains blocked by the `minio/mc` image and Docker-CLI-in-container `local-environment` limitations.

## Decisions made (2026-12-30 STORY-0014 role deletion CLI)

- Added `@wikern/identity` `deleteRole(uow, roleId)` and `RoleInUseError` (`role_in_use`, exposes `agentAssignments`/`userAssignments`). It validates UUID, locks the tenant-scoped role with `FOR UPDATE` and explicit tenant predicate, returns `false` without epoch/audit when absent or cross-tenant, refuses assigned roles before deleting scopes, and otherwise deletes role scopes then role, bumps `authorization_epoch` once, and audits `role.deleted`.
- Worker CLI adds `role:delete --tenant --role` with root/worker scripts outputting `{tenantId, roleId, deleted, authorizationEpoch}`. Assigning a role is serialized against deletion by the role-row lock; assigned roles must be explicitly unassigned first, avoiding implicit effective-permission widening for agents.
- No schema, dependency, env var, package edge, HTTP/MCP, or authorization-semantics change.

## Validation (STORY-0014)

- `pnpm verify` passed: architecture check (16 modules, 27 migration tables with forced RLS/policies), typecheck, **247 unit tests passed (0 failed)**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `roles` **7/7 passed**; expanded 9-suite targeted run (`user-auth`, `auth`, `roles`, `api-contract`, `wiki-api`, `wiki-loop`, `rate-limit`, `mcp-auth`, `tenant-isolation`) **76/76 passed**.
- No migration added or applied; full `pnpm test:integration` remains blocked by the `minio/mc` image and Docker-CLI-in-container `local-environment` limitations.

## Remaining work / known gaps

- Standalone full PRD and historical standalone ADRs were absent from snapshot; docs summarize repository evidence and flag that limitation.
- STORY-0001 through STORY-0012, project rename, framework install, and ADR 0004 planning draft are committed; STORY-0012 is pushed as `bcb92e8`. STORY-0013 (credential rotation CLI, `00f8354`) and STORY-0014 (role deletion CLI, `c8f785d`) are completed/validated and committed locally on `main`; do not push without explicit approval.
- OIDC/SSO, MFA, email verification, password reset, self-registration, browser cookie/CSRF UI, MCP user sessions, role hierarchies, role/credential admin HTTP API/UI, per-resource ACLs/spaces/collections, permission caching/materialized projections/projection fencing, `UnitOfWork` permission widening, user/agent deletion/disable, and removing the gated dev fallback remain unimplemented. Gated dev fallbacks (`x-wikern-tenant-id` / MCP `--tenant`, refused in production) bypass permission checks locally. Preview must not be exposed publicly until full identity exists.
- `CONTROL_STATUS.audit` remains unenforced (audit calls are handler/domain conventions pending enforcement design).
- Product roadmap items (stale/conflict detection, maintenance workflows, connectors/framework adapters) remain planned and need scoping/story definition before work starts.
- Existing product gaps remain as documented in README/docs/PRD (LLM synthesis, embeddings, UI, framework adapters, maintenance workflows).

## Blockers

- `minio/mc:RELEASE-2025-04-16T18-13-26Z` image pull fails (`pull access denied`), blocking full Compose stack/full integration suite in this environment; Postgres + Valkey targeted integration runs work via Compose network with the `deps` service.

## Next action

Pushing STORY-0013/STORY-0014 requires explicit maintainer approval. Next candidates require scoping/approval: OIDC/SSO, password reset/MFA, browser UI/cookie sessions, MCP user sessions, role/credential admin HTTP API/UI (Track C decision), per-resource ACLs, permission caching/projection fencing, user/agent deletion/disable, or product roadmap work (stale/conflict detection, maintenance workflows, connectors). Keep API/MCP private until full identity lands.
