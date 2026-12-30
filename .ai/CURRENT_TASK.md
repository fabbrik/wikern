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
