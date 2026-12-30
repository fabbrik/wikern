# Product Requirements (repository-derived)

> **Source note:** this repository snapshot does not contain a standalone full PRD. This file summarizes the product scope that is evidenced by `README.md`, source documentation comments, runbooks, and code. Do not treat it as a replacement for an external product specification; update it only from verified repository intent.

## Purpose

Wikern enables AI agents built with different frameworks to share one persistent, source-backed wiki without framework-specific storage.

## Core workflow

1. Ingest source material while preserving the original documents.
2. Synthesize wiki pages, connect concepts, and propose updates.
3. Query the wiki with citations tied to exact evidence.
4. Save useful discoveries as durable, versioned knowledge.
5. *(Planned)* detect stale claims, missing links, and conflicting sources.

The direction is inspired by Andrej Karpathy's LLM Wiki pattern (see `README.md`).

## Implemented scope

- **Wiki loop (`@wikern/wiki`):** `ingestWikiSource`, `updateWikiFromSource`, `queryWiki`, `saveDiscovery`; immutable raw sources with provenance to exact page versions; version-pinned citations and replayable retrieval receipts.
- **MCP stdio server (`apps/mcp`):** tools `ingest_source`, `update_wiki`, `query_wiki`, `read_page`, `read_version`, `save_discovery`, `list_pages`, `list_sources`, `read_receipt`; authenticated with the same `WIKERN_AGENT_TOKEN` credentials and per-tool action scopes as the HTTP API (re-authenticated per call; startup refuses invalid/revoked credentials; dev `--tenant` gated by `ALLOW_HEADER_TENANT`).
- **HTTP wiki API (`apps/api`):** `POST /api/v1/wiki/{sources,sources/:sourceId/update,query,discoveries}` over the same loop plus read/list endpoints (`GET /api/v1/wiki/{pages,pages/:slug,pages/:slug/history,pages/:slug/reachable,versions/:versionId,sources,receipts/:receiptId}`), with contract validation, required idempotency keys on writes, rate limits, standard errors, and OpenAPI at `/api/v1/openapi.json`.
- **Authentication and authorization:** tenant-bound, revocable agent bearer credentials (`@wikern/identity`, hashed at rest, CLI-provisioned) enforced on non-public HTTP routes and MCP tool calls; per-action credential scopes (exact, namespace `prefix.*`, or `*`); admin-provisioned tenant users, roles/scope grants, role assignments (created, scope-updated, unassigned, deleted-when-unassigned, and inspected via worker CLI), tenant-scoped agent/credential/session metadata inspection (no secrets), atomic CLI credential rotation, and admin revoke-all-user-sessions via worker CLI, effective permission resolution (agent without roles: credential scopes; agent with roles: role union ∩ credential scopes; user: role union), and a per-tenant authorization epoch bumped transactionally on permission mutations, enforced by the contract preHandler for every protected endpoint and mapped to the same actions for every MCP tool; gated `ALLOW_HEADER_TENANT` fallback (HTTP header and MCP `--tenant`) remains dev/test only.
- **User authentication and sessions (HTTP only, ADR 0004):** admin-provisioned `app_user` records with optional per-tenant canonical email and local scrypt-hashed password; public `POST /api/v1/auth/login` issues a fixed 12-hour opaque bearer session (`wikern_usr_v1_<tenant-uuid>_<secret>`, SHA-256 digest at rest) with an IP-keyed auth rate limit and uniform `401 unauthenticated` failures; `POST /api/v1/auth/logout` revokes only the caller's user session; password changes revoke all active sessions; user sessions resolve role-union permissions per request and attribute wiki writes as `human`. MCP does not accept user sessions.
- **Knowledge:** append-only page versions, links/backlinks, page history, list pages.
- **Retrieval:** lexical search; optional embedding provider interface; retrieval receipts.
- **Platform:** Fastify HTTP API, worker/outbox/audit/retention/billing foundations, PostgreSQL RLS tenant isolation, Docker Compose local environment.
- **Examples:** deterministic LangGraph + Google ADK MCP clients sharing one tenant (examples, not shipped adapters).
- **Operational documentation:** failure-mode runbooks in `docs/runbooks/` (some cover planned subsystems and state reachability honestly).

## Known limits / non-goals for this preview

- User authentication is limited to admin-provisioned local passwords and opaque bearer sessions on the HTTP API; OIDC/SSO, MFA, email verification, password reset, self-registration, browser cookie/CSRF UI, and refresh tokens are not implemented, and MCP remains agent-credential only. Agent/credential/role/user/password/session administration (including credential rotation) is CLI-only (no admin API/UI), credential/session listings never expose secrets, no roles are seeded, and role hierarchy inheritance, per-resource ACLs, classification filters, permission caching/materialized projections, and `UnitOfWork` permission widening are not implemented. Agent credentials without role assignments remain credential-scope based (a `*` credential can call all actions in its tenant); local development/test APIs and MCP retain a gated tenant-header/`--tenant` fallback that bypasses permission checks (refused in production).
- No bundled LLM synthesis provider; default synthesis is deterministic extractive.
- No bundled production embedding provider; query mode is lexical only.
- `apps/web` validates configuration/RLS; it is not yet a browser UI.
- Framework-specific adapters, connectors, maintenance workflows, stale/conflict detection, and production deployment are not shipped.
- This is a development preview; do not expose the Compose stack or use its credentials in production.

## Detailed references

- Status and usage: `README.md`
- Architecture and invariants: `docs/ARCHITECTURE.md`
- Failure behavior: `docs/runbooks/README.md` (repository references FR/NFR/AD identifiers from an external planning baseline; do not invent new identifiers)
