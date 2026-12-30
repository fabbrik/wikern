# Current Task

- **Task ID:** 2026-12-29-story-0007-mcp-credential-auth
- **Title:** Authenticate the MCP server with agent credentials and scopes
- **Status:** Completed (local commit pending; not pushed)
- **Track:** C — Architecture/security (ADR 0002 Stage 3)
- **Workflow:** `.ai/workflows/ARCHITECTURE.md` + `.ai/workflows/FEATURE.md`
- **Story:** `docs/stories/STORY-0007-mcp-credential-auth.md`
- **ADR:** `docs/adr/0002-authentication-principal-model.md`
- **Context loaded:** L0 (`AGENTS.md`, `.ai/STATE.md`), L1 (`docs/ARCHITECTURE.md`, ADR 0002, CODE_MAP), L2 (`apps/mcp/src/*`, `packages/identity/src/*`, `packages/shared/src/config.ts`, tests).

## Objective

Authenticate the stdio MCP server with the same tenant-bound agent credentials and scopes as the HTTP API, failing closed on invalid startup auth and re-authenticating/checking scopes per tool call.

## Acceptance criteria

All criteria in `docs/stories/STORY-0007-mcp-credential-auth.md` are verified.

## Modified/added files

- Added: `apps/mcp/src/auth.ts`, `tests/unit/mcp-auth.test.ts`, `tests/integration/mcp-auth.test.ts`, `docs/stories/STORY-0007-mcp-credential-auth.md`
- Updated: `apps/mcp/src/main.ts`, `apps/mcp/package.json`, `packages/shared/src/config.ts`, `infrastructure/ci/check-architecture.ts`, `pnpm-lock.yaml`, `tests/unit/config.test.ts`, `tests/integration/{wiki-loop,mcp-official-client}.test.ts`, `examples/shared.ts`, `.env.example`, README/docs/ADR/stories/state/metrics/review.

## Validation

- `pnpm run check:architecture`: passed
- `pnpm run typecheck`: passed
- Unit targeted: `mcp-auth`, `config`, `mcp-protocol` passed; full `pnpm verify`: **236 unit tests passed (0 failed)**
- Compose-network integration: `mcp-auth` — **4 passed, 0 failed**; `wiki-loop` + `mcp-official-client` + `auth` — **7 passed, 0 failed**
- Full `pnpm test:integration` not run: `minio/mc` unavailable; `local-environment` needs Docker CLI in test container

## Remaining work / next action

- Commit STORY-0007 locally; no push without explicit approval. Next options: user/role/effective permission-set model, product roadmap story scoping (stale/conflict detection, maintenance workflows, connectors), or credential rotation/admin API.
