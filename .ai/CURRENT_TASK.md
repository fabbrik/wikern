# Current Task

- **Task ID:** 2026-12-29-adr-0003-story-0008-planning
- **Title:** Plan users, roles, and effective permission sets (ADR 0003 + STORY-0008)
- **Status:** Draft — blocked on maintainer approval of ADR 0003; not implemented
- **Track:** C — Architecture/security
- **Workflow:** `.ai/workflows/ARCHITECTURE.md`
- **Story:** `docs/stories/STORY-0008-users-roles-effective-permissions.md`
- **ADR:** `docs/adr/0003-users-roles-effective-permissions.md` (Proposed)
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/ARCHITECTURE.md`, ADR 0002, `docs/PRD.md`, `docs/runbooks/permission-*`), L2 (`packages/identity/*`, `packages/shared/src/repository.ts`, `apps/{api,mcp,worker}/src/*`, `migrations/0013/0014`).

## Objective

Produce a reviewable architecture decision and scoped story for adding admin-provisioned users, roles, role scope grants, role assignments, an effective permission set, and a per-tenant authorization epoch to action-level authorization on HTTP and MCP, without starting implementation before approval.

## Deliverables

- Added `docs/adr/0003-users-roles-effective-permissions.md` (Proposed; five approval questions with recommendations).
- Added `docs/stories/STORY-0008-users-roles-effective-permissions.md` (Draft, blocked on ADR approval; acceptance criteria, scope/non-goals, validation plan).
- Updated `docs/adr/README.md`, `.ai/STATE.md`, `.ai/CURRENT_TASK.md`.

## Validation

- Planning/docs-only change: no application code, migrations, tests, config, or dependencies changed.
- `pnpm verify` not required/re-run for docs-only edits; previous STORY-0007 validation remains green (236 unit tests, targeted Compose-network integration) and `4e2c059` is pushed.
- Checked migration conventions against `0013_identity_credentials.sql` and `0014_credential_scopes.sql`; ADR respects AD-5 (tenant-only RLS) and AD-9 (`@wikern/identity` sole writer).

## Remaining work / next action

- Commit this planning draft locally; do not push without explicit approval.
- Await maintainer answers to ADR 0003 approval questions. If approved, convert STORY-0008 to Ready and implement migration 0015 + identity effective permissions + HTTP/MCP wiring + CLI + tests.
