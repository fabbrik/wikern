# Current Task

- **Task ID:** 2026-12-30-story-0009-user-authentication-sessions
- **Title:** Implement tenant-scoped user password authentication and sessions (ADR 0004 / STORY-0009)
- **Status:** Implemented, validated, and committed locally on `main`; not pushed (push requires explicit approval)
- **Track:** C — Architecture/security
- **Workflow:** `.ai/workflows/ARCHITECTURE.md`
- **Story:** `docs/stories/STORY-0009-user-authentication-sessions.md`
- **ADR:** `docs/adr/0004-user-authentication-sessions.md` (Accepted and implemented)
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/ARCHITECTURE.md`, ADR 0002/0003/0004, `docs/PRD.md`, `docs/TEST_STRATEGY.md`), L2 (`packages/identity/*`, `packages/wiki/src/internal/loop.ts`, `apps/api/src/{auth,contract,rate-limit,main,routes/*}.ts`, `apps/worker/src/identity-cli.ts`, `packages/shared/src/{tenant,audit-entry,outbox}.ts`, migrations `0010`/`0015`/`0016`, tests).

## Deliverables

- Migration `migrations/0016_user_auth_sessions.sql`: canonical nullable `app_user.email` + per-tenant partial unique index, `user_password`, `user_session` with composite tenant FKs/checks/indexes and forced tenant-only RLS; applied locally (16/16).
- `@wikern/identity`: `validation.ts` email/password helpers; `roles.ts` email support + `UserEmailConflictError`; `user-auth.ts` scrypt hash/verify with dummy path, opaque session token helpers, password auth, session create/authenticate/revoke/revoke-all, audits; public exports in `src/index.ts`.
- `apps/api`: contract modes `'not-required'`/`'authenticated'` and IP-keyed `auth` rate bucket; `routes/auth.ts` login/logout; `auth.ts` prefix dispatch/user-session principal/permissions; `routes/wiki.ts` actor attribution; `main.ts` registration.
- `packages/wiki`: `WikiActor`/`WikiActorInput` human/agent attribution in loop.
- `apps/worker/src/identity-cli.ts` + root/worker packages: `--password-stdin`, optional `--email`, `user:set-password`.
- Tests: `tests/unit/user-auth.test.ts` (8) and `tests/integration/user-auth.test.ts` (6 covering lifecycle/audit/RLS, login/logout/uniform failures/no replay/agent 403, IP-keyed rate limit, mid-session role changes, human attribution, cross-tenant isolation, CLI stdin, expiry/revocation/password-change).
- Docs updated: README/PRD/ARCHITECTURE/CODE_MAP/TEST_STRATEGY/PROJECT_CONTEXT, ADR 0002/0003/0004 + indexes, permission runbooks/index, STORY-0009, `.ai/STATE.md`/`REVIEW.md`/`METRICS.md`.

## Validation

- `pnpm verify`: architecture check (16 modules, 27 migration tables tenant-scoped with forced RLS/policies), typecheck, **247 unit tests passed, 0 failed**.
- Compose-network integration via `node:24-alpine` on `wikern_default`: `user-auth` + `auth` + `roles` + `api-contract` + `wiki-api` + `wiki-loop` + `rate-limit` + `mcp-auth` + `tenant-isolation` — **70 passed, 0 failed**.
- Migration applied locally: `pnpm db:migrate` -> `applied: 1, total: 16` (with inline local Compose env; no `.env`).
- Full `pnpm test:integration` not run: unavailable `minio/mc` image and `local-environment` needing Docker CLI inside test container.

## Remaining work / next action

- Push STORY-0009 only with explicit maintainer approval; otherwise continue with a scoped next story.
- Remaining non-goals stay documented: OIDC/SSO, MFA/email verification/password reset, self-registration, browser cookie/CSRF UI, MCP user sessions, role/credential admin API/UI, per-resource ACLs/classification filters, role hierarchy, permission caching/projections, credential rotation, removing gated dev fallbacks.
