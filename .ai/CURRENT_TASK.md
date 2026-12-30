# Current Task

- **Task ID:** 2026-12-30-public-docs-review
- **Title:** Public documentation review and onboarding cleanup
- **Status:** Second review complete and validated; user explicitly authorized commit and push
- **Track:** A — documentation-only fixes (`.ai/workflows/QUICK_FIX.md`)
- **Context:** L0 AGENTS/current task/state; L1 QUICK_FIX, conventions, test strategy, code map; L2 public docs, manifests, env example, Compose, MCP launchers, identity CLI, demo seed/config, API readiness; L3 architecture reference read to verify public implementation claims and migration lifecycle.

## Deliverables

- Reworked `README.md`; added `docs/README.md`, `docs/MCP.md`, `docs/HTTP_API.md`, `docs/IDENTITY.md`.
- Updated `CONTRIBUTING.md`, `SECURITY.md`, `.env.example`, `migrations/README.md`, `docs/{ARCHITECTURE,CODE_MAP,CONVENTIONS,PRD,PROJECT_CONTEXT}.md`, and `docs/runbooks/{README,empty-retrieval,search-unavailable}.md`.
- Updated `.ai/{CURRENT_TASK,STATE,REVIEW}.md`; archived prior task/state in `.ai/archive/2026-12-30-before-public-docs-review.md`.
- Fixed missing host environment/tenant setup, overloaded README reference material, relative MCP launch path, ambiguous endpoint prefixes, inline password examples, stale migration/auth claims, and historical-baseline wording. Runtime behavior unchanged.

## Validation

- `corepack pnpm verify`: pnpm 10.18.0, Node v26.3.0; architecture check and typecheck passed; **247 unit tests passed, 0 failed**.
- Local Markdown target/anchor check: **122 links across 53 public documentation files**, all resolved.
- `git diff --check`: passed. HTTP shell examples pass `sh -n`; source/schema checked, not executed against an API.
- Second pass corrected demo tenant mismatch and current runbook reachability; added an HTTP ingest/update/query walkthrough and tenant-wide idempotency guidance.
- GitHub read-only checks: repository already public; About description still says MCP is planned; Security page exposes private vulnerability reporting.
- Full stack, demo, and integration suite not run: only Postgres and Valkey running; previous MinIO pull issue not re-tested. No full git-history secret audit performed. No new tests needed for documentation-only edits.

## Remaining work / next action

User requested commit/push in this follow-up; delivery includes the three existing local commits (`00f8354`, `c8f785d`, `3dfdc64`) on main plus the documentation commit. Perform a fresh full-stack quick-start/demo smoke test before promoting the preview; correct GitHub About text. No release requested. Existing untracked `wikern.code-workspace` was not modified. Prior STORY-0013/0014 baseline and historical validation remain in the archive.
