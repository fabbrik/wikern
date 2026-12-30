# Current Task

- **Task ID:** 2026-12-30-story-0012-role-assignment-inspection
- **Title:** Role assignment inspection CLI (STORY-0012 within ADR 0003)
- **Status:** Completed, validated, and committed locally on `main`; not pushed (push requires explicit approval)
- **Track:** B — Feature
- **Workflow:** `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0012-role-assignment-inspection.md`
- **ADR:** none required; read-only visibility for accepted ADR 0003 assignment model
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/CODE_MAP.md`, `docs/TEST_STRATEGY.md`, ADR 0003, STORY-0008/0010/0011), L2 (`packages/identity/src/internal/roles.ts`, `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts`, `tests/integration/roles.test.ts`, manifests).

## Deliverables

- `packages/identity/src/internal/roles.ts` + `src/index.ts`: `RoleAssignmentListing` type and read-only `listRoleAssignments(uow)` joining agent/user assignments to roles with tenant predicates/RLS and deterministic ordering.
- `apps/worker/src/identity-cli.ts` + root/worker `package.json`: `role:assignment:list --tenant` with root/worker scripts outputting assignment metadata and authorization epoch.
- `tests/integration/roles.test.ts`: new test covering agent/user listings, role names, CLI output, tenant isolation, unassignment reflection, and no cross-tenant leakage.
- Docs/state: README, ARCHITECTURE, CODE_MAP, TEST_STRATEGY, PRD, PROJECT_CONTEXT, ADR 0003/index, stories index, STORY-0012, `.ai/{STATE,REVIEW,METRICS,CURRENT_TASK}.md`.

## Validation

- `pnpm verify`: architecture check, typecheck, **247 unit tests passed, 0 failed**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `roles` **6/6 passed**; expanded 9-suite targeted run **74/74 passed**.
- No new migration/dependency/env/package edge; full `pnpm test:integration` not run (unavailable `minio/mc` image; `local-environment` requires Docker CLI inside test container).

## Remaining work / next action

- Obtain explicit maintainer approval before pushing STORY-0012 (`git push origin main`).
- Next candidates need scoping/approval: conflict/stale detection (Track C ADR), credential rotation, OIDC/SSO, password reset/MFA, browser UI/cookie sessions, MCP user sessions, role/credential admin HTTP API/UI (Track C decision), per-resource ACLs, permission caching/projection fencing, or product roadmap work (maintenance workflows, connectors).
