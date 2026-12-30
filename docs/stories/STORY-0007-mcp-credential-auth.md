# STORY-0007: Authenticate the MCP server with agent credentials and scopes

- **Story ID:** STORY-0007
- **Status:** Completed
- **Track:** C — Architecture/security (ADR 0002 Stage 3)
- **Owner/date:** implementation agent — 2026-12-29

## Objective

Authenticate the stdio MCP server with the same tenant-bound agent credentials and scopes used by the HTTP API, and make `--tenant` an explicit local-development stand-in that production refuses.

## Business context

ADR 0002 §6 calls for `apps/mcp` to accept the same credential through its launcher/environment instead of trusting `--tenant`. Today any caller who can launch the server can name any tenant and every tool is callable regardless of the credential's scopes. Reusing `@wikern/identity` keeps one credential model and one action vocabulary across HTTP and MCP.

## Acceptance criteria

- [x] `loadConfig('mcp')` exposes the optional `WIKERN_AGENT_TOKEN` credential; no other role exposes it, and whitespace/empty is ignored.
- [x] `apps/mcp` authenticates the token inside `withTenant` before serving, derives tenant and agent from the credential (never from CLI args), and refuses to start on malformed, unknown, expired, or revoked credentials.
- [x] Each MCP tool maps to the same action name used by the HTTP API (`wiki.source.ingest`, `wiki.source.apply`, `wiki.query`, `wiki.discovery.save`, `wiki.page.list`, `wiki.page.read`, `wiki.page.history`, `wiki.page.traverse`, `wiki.version.read`, `wiki.source.list`, `wiki.receipt.read`) and is denied with a `forbidden` tool error when the credential's scopes do not allow it. (Only the implemented nine MCP tools map; the HTTP-only history/traverse actions have no MCP tool.)
- [x] Credentials are re-authenticated per tool call so revocation/expiry takes effect for a running server; page authorship uses the credential's agent id.
- [x] `--tenant` is accepted only when `ALLOW_HEADER_TENANT=true` (local development/test; still refused in production); combining it with `WIKERN_AGENT_TOKEN` or `--agent-id` with a credential is rejected. `--agent-id` remains available only with the dev `--tenant` stand-in.
- [x] Unit tests cover tool-to-action mapping and scope enforcement; integration tests cover credential startup, allowed/denied actions, wildcard scopes, mid-session revocation, malformed/missing config refusal, and the gated dev fallback; `pnpm verify` passes.
- [x] Docs/ADR/story/state/metrics/review updated; local commit only, no push.

## Validation evidence

- `pnpm verify` — architecture check passed, typecheck passed, 236 unit tests passed (0 failed), including new `tests/unit/mcp-auth.test.ts` and config tests.
- Compose-network integration `tests/integration/mcp-auth.test.ts` — 4 passed, 0 failed (credential startup/authorship/scopes, wildcard + mid-session revocation, startup refusals, gated dev fallback).
- Compose-network integration `tests/integration/wiki-loop.test.ts` + `mcp-official-client.test.ts` + `auth.test.ts` — 7 passed, 0 failed.
- Full `pnpm test:integration` not run: `minio/mc` image unavailable; `local-environment` needs Docker CLI in the test container.

## Scope

- `packages/shared/src/config.ts` (optional `agentToken` for role `mcp`), `apps/mcp/src/{main,auth,tools}.ts`, `infrastructure/ci/check-architecture.ts` (`mcp -> identity` edge), tests, `.env.example`, README/docs (CODEmap, ARCHITECTURE, PROJECT_CONTEXT, PRD, TEST_STRATEGY, ADR 0002), examples env flag, `.ai` state.

## Out of scope

- User accounts/sessions, roles/ACL/effective permission sets, MCP transports other than stdio, MCP OAuth, credential rotation/admin API, retiring the dev `--tenant` stand-in.
- New migrations or schema changes (reuses migrations 0013/0014).

## Affected modules and files

- Modules: `apps/mcp`, `@wikern/shared` config, architecture check.
- Files: `apps/mcp/src/main.ts`, `apps/mcp/src/auth.ts` (new), `apps/mcp/src/tools.ts`, `packages/shared/src/config.ts`, `infrastructure/ci/check-architecture.ts`, tests, docs, `.ai`.

## Architecture constraints

- Package edges: add deliberate `identity` edge to `ALLOWED_EDGES.mcp` (no cycle: identity depends only on audit/shared).
- Tenant/RLS: all credential lookups and tool operations run inside `withTenant` using the RLS-respecting pool; no new tables.
- Config/security: `process.env` remains only in `packages/shared/src/config.ts`; never print the token; production still refuses `ALLOW_HEADER_TENANT=true`.
- ADR required? No new decision — implements ADR 0002 stage 6; update ADR evidence.

## Implementation steps

1. Add optional `agentToken` config for role `mcp`; allow `mcp -> identity` edge.
2. Add tool action map and authorization wrapper (`apps/mcp/src/auth.ts`).
3. Update `apps/mcp/src/main.ts` CLI/auth resolution and fail-fast startup.
4. Update existing MCP tests, add unit + integration auth coverage; update examples env flag.
5. Update docs/state; run targeted checks + `pnpm verify` + Compose-network integration where feasible.

## Validation commands

- Targeted unit: `node --test tests/unit/mcp-protocol.test.ts tests/unit/config.test.ts`
- `pnpm verify`
- Integration: `tests/integration/mcp-auth.test.ts`, `tests/integration/mcp-official-client.test.ts`, `tests/integration/wiki-loop.test.ts` against Compose network if available.
- Docs/runbook check if runbooks change: `tests/unit/runbooks.test.ts`.

## Definition of done

- [x] Acceptance criteria verified with evidence
- [x] Tests added/updated, no tests weakened
- [x] `pnpm verify` passes (and relevant integration tests)
- [x] Docs/ADR/CODE_MAP updated
- [x] `.ai/CURRENT_TASK.md`, `.ai/STATE.md`, `.ai/METRICS.md`, `.ai/REVIEW.md` updated
- [x] No secrets/unrelated changes; local commit only unless push approved

## Risks and dependencies

- Double `withTenant` transaction per MCP call (auth check + operation) is deliberate so revocation applies to a running server; acceptable for stdio tool cadence.
- Integration tests require Postgres/Valkey Compose network (same constraints as existing auth tests).
