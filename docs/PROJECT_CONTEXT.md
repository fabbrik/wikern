# Project Context

Wikern is an early-stage, local-first knowledge engine for persistent, source-backed wikis shared by AI agents. It is a **development preview**, not a production-ready service.

## Stack and environment

- **Language/runtime:** TypeScript (strict, TypeScript 7), Node.js 24+, native type-stripping with explicit `.ts` imports; no build step.
- **Package manager:** pnpm 10.18.0 workspaces (`apps/*`, `packages/*`, `examples`).
- **Data/infra:** PostgreSQL 18 + pgvector, Valkey, Docker Compose, S3-compatible object storage (MinIO in development).
- **Surfaces today:** Fastify HTTP API (`apps/api`, agent bearer + user-session authentication and effective-permission authorization, email/password login/logout), stdio MCP tools server (`apps/mcp`, agent credentials/effective permissions only with dev-only gated `--tenant`), background worker + identity CLI (`apps/worker`), config/RLS check (`apps/web` only).
- **Default behavior without external providers:** deterministic extractive page synthesis; lexical retrieval (`mode: "lexical"`).

## Architecture in one paragraph

`apps/*` are thin surfaces/composition roots. `packages/*` own domain capabilities with a single public `src/index.ts` boundary and implementation in `src/internal/`. `@wikern/wiki` orchestrates ingestion, synthesis, knowledge, and retrieval without owning tables. PostgreSQL migrations create tenant-scoped tables with forced RLS; write/request paths use the RLS-constrained `DATABASE_URL`, and only the worker may use `WORKER_DATABASE_URL`. `infrastructure/ci/check-architecture.ts` enforces one-way package edges, no cycles, config-only `process.env` reads, and migration RLS rules.

## Constraints to preserve

- Tenant isolation (RLS + transaction-scoped tenant context), append-only page versions, and source/receipt provenance.
- Package boundaries and declared dependency edges; no framework dependencies in core packages.
- Single config module (`packages/shared/src/config.ts`); no ad hoc environment reads.
- Forward-only migrations; no editing shipped migration files.
- Honest documentation: implemented admin-provisioned local-password user login/opaque sessions and roles/effective permission sets must not be described as OIDC/SSO, self-registration/password reset/MFA, browser cookie/CSRF UI, MCP user sessions, role admin APIs/UI, per-resource ACLs, or permission caches; other planned features (LLM synthesis, embeddings, adapters, UI, connectors) must stay labeled planned.
- Never commit secrets or expose the development stack.

## Repository map (see `docs/CODE_MAP.md` for detail)

```text
apps/api         Fastify HTTP API (health/readiness/metrics, organizations, wiki loop + read/list, login/logout, agent + user-session auth)
apps/mcp         Stdio MCP JSON-RPC tools server over the wiki loop (agent-credential auth + effective permissions)
apps/worker      Background jobs: outbox, audit chaining, retention, metering; identity/role/user/password/session CLI (create/assign/set-scopes/unassign/delete/list/assignment-list/inspect/rotate/revoke)
apps/web         Configuration/RLS validation only (not a UI)
packages/wiki    Framework-neutral ingest → update → query → save loop
packages/identity Agent/credential/role/user entities + local passwords/opaque sessions + credential rotation + effective permissions + authorization epoch (OIDC/ACLs planned)
packages/...     Other domain modules (knowledge, retrieval, ingestion, audit, ...)
examples/        Deterministic LangGraph + Google ADK MCP demo (not adapters)
migrations/      Forward-only SQL migrations 0001–0016
docs/            Context, architecture, code map, conventions, ADRs, runbooks
.ai/             Lightweight task state, workflows, templates, policies
```

## Existing documentation to reuse

- `README.md` — product overview, commands, current status/limits.
- `AGENTS.md` — cross-agent bootstrap rules.
- `CONTRIBUTING.md`, `SECURITY.md` — contribution/security policy.
- `docs/runbooks/` — failure-mode runbooks (some planned subsystems explicitly marked unreachable).
- `migrations/README.md` — migration rules.
- `.opencode/skills/wikern-maintainer/SKILL.md` — OpenCode maintenance checklist.

## Environment notes and known gaps

- Local host integration tests may need Compose service hostnames (`postgres`, `valkey`); see `docs/TEST_STRATEGY.md`.
- Some integration tests need Docker/Compose; the full `pnpm dev` stack may be affected by image availability in restricted environments.
- No standalone full PRD or standalone ADRs existed before the lean framework; `docs/PRD.md`, `docs/ARCHITECTURE.md`, and `docs/adr/` record repository-grounded context without inventing requirements.
