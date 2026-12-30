# Current Task

- **Task ID:** 2026-12-30-story-0013-credential-rotation-cli
- **Title:** Credential rotation CLI (STORY-0013 within ADR 0002)
- **Status:** Completed, validated, and committed locally on `main`; not pushed (push requires explicit approval)
- **Track:** B — Feature
- **Workflow:** `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0013-credential-rotation-cli.md`
- **ADR:** none required; credential lifecycle operation within accepted ADR 0002
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/CODE_MAP.md`, `docs/TEST_STRATEGY.md`, ADR 0002/0004, STORY-0005/0011/0012), L2 (`packages/identity/src/internal/credentials.ts`, `packages/identity/src/index.ts`, `apps/worker/src/identity-cli.ts`, `tests/integration/auth.test.ts`, manifests).

## Deliverables

- `packages/identity/src/internal/credentials.ts` + `src/index.ts`: `rotateCredential(uow, credentialId, { label, scopes, expiresAt? })`, `RotateCredentialInput`/`RotatedCredential`, and `CredentialNotActiveError`; tenant-scoped locked target, atomic issue+revoke inside caller transaction, existing audit/epoch semantics.
- `apps/worker/src/identity-cli.ts` + root/worker `package.json`: `credential:rotate --tenant --credential --label --scope [--expires-at]` with root/worker scripts outputting replacement metadata, previous revocation timestamp, epoch, and new token once.
- `tests/integration/auth.test.ts`: rotation test covering direct/CLI/HTTP behavior, scopes/expiry/label, epoch/audit, revoked/cross-tenant/invalid rejection, listings, and no token/hash leakage.
- Docs/state: README, ARCHITECTURE, CODE_MAP, TEST_STRATEGY, PRD, PROJECT_CONTEXT, ADR 0002/0004/index, stories index, STORY-0013, `.ai/{STATE,REVIEW,METRICS,CURRENT_TASK}.md`.

## Validation

- `pnpm verify`: architecture check, typecheck, **247 unit tests passed, 0 failed**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `auth` **6/6 passed**; expanded 9-suite targeted run **75/75 passed**.
- No new migration/dependency/env/package edge; full `pnpm test:integration` not run (unavailable `minio/mc` image; `local-environment` requires Docker CLI inside test container).

## Remaining work / next action

- Obtain explicit maintainer approval before pushing STORY-0013 (`git push origin main`).
- Next candidates need scoping/approval: conflict/stale detection (Track C ADR), OIDC/SSO, password reset/MFA, browser UI/cookie sessions, MCP user sessions, role/credential admin HTTP API/UI (Track C decision), per-resource ACLs, permission caching/projection fencing, or product roadmap work (maintenance workflows, connectors).
