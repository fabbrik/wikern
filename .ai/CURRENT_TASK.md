# Current Task

- **Task ID:** 2026-12-30-adr-0004-story-0009-planning
- **Title:** Plan tenant-scoped user password authentication and sessions (ADR 0004 + STORY-0009)
- **Status:** Draft — blocked on maintainer approval of ADR 0004; not implemented
- **Track:** C — Architecture/security
- **Workflow:** `.ai/workflows/ARCHITECTURE.md`
- **Story:** `docs/stories/STORY-0009-user-authentication-sessions.md`
- **ADR:** `docs/adr/0004-user-authentication-sessions.md` (Proposed)
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/ARCHITECTURE.md`, ADR 0002/0003, `docs/PRD.md`), L2 (`packages/identity/*`, `apps/api/src/{auth,contract,rate-limit,routes/organizations,server}.ts`, `apps/worker/src/identity-cli.ts`, `packages/shared/src/{tenant,repository}.ts`, `packages/wiki/src/internal/loop.ts`, migrations `0010`/`0015`, tests).

## Objective

Produce a reviewable architecture decision and scoped story for local password login, tenant-scoped opaque user sessions, HTTP login/logout contracts, and CLI provisioning for admin-provisioned users, including human author attribution, without starting implementation before approval.

## Deliverables

- Added `docs/adr/0004-user-authentication-sessions.md` (Proposed; five approval questions with recommendations).
- Added `docs/stories/STORY-0009-user-authentication-sessions.md` (Draft, blocked on ADR approval; acceptance criteria, scope/non-goals, validation plan).
- Updated `docs/adr/README.md`, `docs/stories/README.md` (also added missing STORY-0007/0008 links), `.ai/STATE.md`, `.ai/CURRENT_TASK.md`.
- No application code, migrations, tests, config, or dependencies changed.

## Validation

- Docs/task-state-only change: architecture-check/typecheck/unit suite not affected by content but not re-run in this planning step (prior STORY-0008 baseline: `pnpm verify` 239 unit tests pass).
- Checked proposal against existing RLS pattern (`packages/shared/src/tenant.ts`), identity token hashing/effective resolution, HTTP contract/rate-limit/auth wiring, migration `0015`, and wiki author constraints (`migrations/0010_pages.sql`).

## Remaining work / next action

- Commit this planning draft locally; do not push without explicit approval.
- Await maintainer answers to ADR 0004 approval questions. If approved, convert STORY-0009 to Ready and implement migration `0016`, identity password/session APIs, contract mode additions, API login/logout + session auth, human attribution, CLI, tests, and docs.
