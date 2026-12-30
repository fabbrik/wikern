# Current Task

- **Task ID:** 2026-12-30-story-0011-identity-inspection-session-administration
- **Title:** Identity inspection and admin session revocation CLI (STORY-0011 within ADR 0002/0003/0004)
- **Status:** Completed, validated, and committed locally on `main`; not pushed (push requires explicit approval)
- **Track:** B — Feature
- **Workflow:** `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0011-identity-inspection-session-administration.md`
- **ADR:** none required; exposes existing identity seams inside accepted ADR 0002/0003/0004
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/CODE_MAP.md`, `docs/TEST_STRATEGY.md`, ADR 0002/0003/0004, STORY-0008/0009/0010), L2 (`packages/identity/src/internal/{credentials,user-auth,roles}.ts`, `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts`, `tests/integration/{auth,user-auth,roles}.test.ts`, manifests).

## Deliverables

- `packages/identity/src/internal/credentials.ts` + `user-auth.ts` + `src/index.ts`: `listAgents`, `listCredentials` (explicit metadata columns, deterministic order, no token hash), `listUserSessions` (validates user in caller tenant, returns session metadata only).
- `apps/worker/src/identity-cli.ts` + root/worker `package.json`: `agent:list`, `credential:list`, `user:session:list`, `user:session:revoke`; metadata-only JSON output; revoke-all validates tenant user and delegates to existing idempotent `revokeUserSessions`.
- `tests/integration/auth.test.ts`: new test for tenant-isolated agent/credential direct + CLI listing, no secret/hash output, cross-tenant agent issue rejection.
- `tests/integration/user-auth.test.ts`: new test for metadata-only session listing, tenant/missing-user errors, CLI session list/revoke invalidating HTTP access, idempotent repeat, and exactly one `user.sessions_revoked` audit row.
- Docs/state: README, ARCHITECTURE, CODE_MAP, TEST_STRATEGY, PRD, PROJECT_CONTEXT, ADR 0002/0003/0004/index, stories index, STORY-0011, `.ai/{STATE,REVIEW,METRICS,CURRENT_TASK}.md`.

## Validation

- `pnpm verify`: architecture check, typecheck, **247 unit tests passed, 0 failed**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `auth` + `user-auth` **12/12 passed**; expanded targeted run (`user-auth`, `auth`, `roles`, `api-contract`, `wiki-api`, `wiki-loop`, `rate-limit`, `mcp-auth`, `tenant-isolation`) **73/73 passed**.
- No new migration/dependency/env/package edge; full `pnpm test:integration` not run (unavailable `minio/mc` image; `local-environment` requires Docker CLI inside test container).

## Remaining work / next action

- Obtain explicit maintainer approval before pushing STORY-0011 (`git push origin main`).
- Next candidates need scoping/approval: conflict/stale detection (Track C ADR), credential rotation, OIDC/SSO, password reset/MFA, browser UI/cookie sessions, MCP user sessions, role/credential admin HTTP API/UI (Track C decision), per-resource ACLs, permission caching/projection fencing, or product roadmap work (maintenance workflows, connectors).
