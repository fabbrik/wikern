# Current Task

- **Task ID:** 2026-12-30-story-0010-identity-administration-lifecycle
- **Title:** Complete local identity administration lifecycle (STORY-0010 within ADR 0003)
- **Status:** Completed, validated, and committed locally on `main`; not pushed (push requires explicit approval)
- **Track:** B — Feature
- **Workflow:** `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0010-identity-administration-lifecycle.md`
- **ADR:** none required; completes the accepted ADR 0003 local CLI/identity seam
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/CODE_MAP.md`, `docs/TEST_STRATEGY.md`, ADR 0003, STORY-0008/0009, `docs/runbooks/permission-change-mid-flight.md`), L2 (`packages/identity/src/internal/{roles,permissions,scopes,validation}.ts`, `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts`, `apps/api/src/{auth,contract}.ts`, `tests/integration/roles.test.ts`, `tests/unit/user-auth.test.ts`).

## Deliverables

- `packages/identity/src/internal/roles.ts` + `src/index.ts`: idempotent `removeRoleFromAgent`/`removeRoleFromUser` (tenant-scoped existence validation, epoch bump + `agent_role.unassigned`/`user_role.unassigned` audit only on actual deletion); `setRoleScopes` returns normalized scopes.
- `apps/worker/src/identity-cli.ts` + root/worker `package.json`: `role:set-scopes`, `role:unassign`, `role:list`, `user:list`; listings expose tenant epoch, roles/users, and exclude secrets/hashes/tokens.
- `tests/integration/roles.test.ts`: new CLI role lifecycle test covering scope update propagation to HTTP, unassignment revoking user access, idempotent repeat without epoch/audit, listings, audit events, and agent no-role fallback semantics.
- `tests/unit/user-auth.test.ts`: deterministic tampered scrypt hash assertion (fixed 1-in-64 flake when hash ended in `A`).
- Docs/state: README, PRD, ARCHITECTURE, CODE_MAP, TEST_STRATEGY, PROJECT_CONTEXT, ADR 0003, stories index, STORY-0010, `.ai/{STATE,REVIEW,METRICS,CURRENT_TASK}.md`.

## Validation

- `pnpm verify`: architecture check (16 modules, 27 migration tables with forced RLS/policies), typecheck, **247 unit tests passed, 0 failed**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `roles` + `auth` + `user-auth` + `mcp-auth` **21/21 passed**; expanded targeted run (`user-auth`, `auth`, `roles`, `api-contract`, `wiki-api`, `wiki-loop`, `rate-limit`, `mcp-auth`, `tenant-isolation`) **71/71 passed**.
- No new migration/dependency/env/package edge; full `pnpm test:integration` not run (unavailable `minio/mc` image; `local-environment` requires Docker CLI inside test container).

## Remaining work / next action

- Obtain explicit maintainer approval before pushing STORY-0010. Once approved: `git push origin main` (local commit to follow).
- Next candidates need scoping/approval: OIDC/SSO, password reset/MFA, browser UI/cookie sessions, MCP user sessions, role/credential admin HTTP API/UI (Track C decision), per-resource ACLs, permission caching/projection fencing, credential rotation, or product roadmap work (stale/conflict detection, maintenance workflows, connectors).
