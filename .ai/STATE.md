# Project State

## Snapshot

- **Repo:** `/Volumes/AI/dev/wikern`, branch `main`.
- **Remote baseline checked before this delivery:** `bcb92e8` (STORY-0012; prior pushed `5a21f1b` STORY-0011, `6c8482e` STORY-0010, `d38f5da` STORY-0009, `b2e23bb` ADR 0004 planning draft, `46479ef` STORY-0008, `4e2c059` STORY-0007, `9f94fc9` STORY-0006, `3074d67` bearer auth, `3611671` rename, `813203a` framework; feature baseline `4ba7d64`). User has now explicitly authorized the documentation commit and push.
- **Framework installation:** completed and committed/pushed with setup (`813203a`).
- **Latest feature slice (included in authorized push):** STORY-0014 (`c8f785d`) — role deletion CLI — guarded tenant-scoped `deleteRole` (refuses assigned roles with counts, idempotent false when absent/cross-tenant, one epoch bump and `role.deleted` audit on deletion), `RoleInUseError`, worker CLI `role:delete`, integration coverage for refusal/idempotency/isolation/audit/name-reuse/unassign-then-delete. Prior local commit STORY-0013 (`00f8354`).
- **Current stage (implemented, validated):** STORY-0014 completed within ADR 0003; STORY-0013 (credential rotation CLI) and STORY-0012 and earlier are complete (STORY-0013/0014 committed locally, STORY-0012 pushed). Full HTTP user login/sessions and local CLI identity administration/inspection/rotation exist; MCP remains agent-credential-only. OIDC/SSO, password reset/MFA, browser cookie/UI, role/credential admin HTTP API/UI, per-resource ACLs, user/agent deletion/disable, and permission caching remain future work.
- **Current capabilities:** wiki loop + stdio MCP server with agent credential auth and per-tool effective-permission checks + full HTTP wiki loop/read/list/history/traversal endpoints + HTTP agent bearer auth and user password login/opaque session auth with effective-permission authorization (admin-provisioned users/roles/assignments, CLI role scope updates/unassignment/guarded deletion/listing/assignment-listing, metadata-only agent/credential/session inspection, atomic CLI credential rotation, admin session revocation, tenant authorization epoch, 12h sessions) + deterministic source provenance/retrieval receipts + examples (LangGraph/Google ADK); preview limits remain (no bundled LLM/embedding provider, web is config check only, dev `ALLOW_HEADER_TENANT` fallbacks bypass permissions locally; OIDC/SSO, MCP user sessions, admin HTTP API/UI, per-resource ACLs, permission caches future).

## Current task — 2026-12-30-public-docs-review

- **Status:** Second documentation review completed and validated; commit/push explicitly authorized by user.
- **Scope:** README and public usage/developer documentation, reference accuracy, navigation, and public-preview readiness. No application, migration SQL, dependency, or security-boundary changes.
- **Changes:** README rewritten around value, current limits, quick start, demo, and navigation; added `docs/{README,MCP,HTTP_API,IDENTITY}.md`; improved CONTRIBUTING/SECURITY; corrected migration startup, protocol-reference location, historical planning context, runbook logging, and `.env.example` comments. Updated CODE_MAP and archived previous task/state history.
- **Second-pass corrections:** Fixed demo tenant mismatch, added HTTP ingest/update/query walkthrough with tenant-scoped idempotency keys, and corrected current empty-retrieval/search-error runbook behavior. HTTP examples passed shell syntax checks but were not exercised against the API.
- **Decisions:** Keep development-preview status explicit; document implemented auth accurately; separate reference commands from a runnable tutorial; preserve historical stories/ADRs; no remote metadata changes.
- **Validation:** `corepack pnpm verify` using pnpm 10.18.0 on Node v26.3.0 passed (architecture, typecheck, 247 unit tests, 0 failed); 122 relative Markdown targets/anchors across 53 public docs resolved; `git diff --check` passed. GitHub repository metadata and private reporting link inspected read-only.
- **Remaining:** Fresh full-stack quick-start/demo and full integration suite not run (only Postgres/Valkey currently running; earlier MinIO image constraint remains un-retested). GitHub is already public; About description incorrectly says MCP is planned. No full git-history secret audit performed.
- **Next action:** Deliver the authorized commit/push (including three existing local main commits); run a fresh full-stack smoke test and update GitHub About to “A persistent, source-backed wiki for AI agents. Development preview with an HTTP API and stdio MCP server.” No release requested.
- **Unrelated local file:** Existing untracked `wikern.code-workspace` left untouched.

## Archived history

Previous task deliverables, decisions, and validation are preserved in [the pre-review archive](archive/2026-12-30-before-public-docs-review.md). The snapshot above retains the local feature baseline; fetch confirmed local main is ahead of origin/main by three commits with no divergence before the documentation commit.
