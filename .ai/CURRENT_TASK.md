# Current Task

- **Task ID:** 2026-12-29-project-rename-wikern
- **Title:** Rename repository project references to Wikern
- **Status:** In progress
- **Track:** A — Quick fix (repository-wide naming cleanup requested by maintainer)
- **Workflow:** `.ai/workflows/QUICK_FIX.md`
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), repo-wide reference scan for old project name.

## Objective

Remove old project-name references and use Wikern consistently across packages, code identifiers, environment/database/object-storage development identifiers, compose project/service references, migrations, tests, docs, and state.

## Notes

- Historical shipped migration files contain role names/comments; updated because fresh database initialization and existing migrations must agree on the new role identifiers. Recorded as an explicit maintainer-requested rename exception.
- Validation requires refreshed lockfile/node_modules and a fresh Wikern Compose Postgres/Valkey stack for integration tests.

## Next action

Refresh dependencies, validate with `pnpm verify`, then continue STORY-0005 authentication work on top.
