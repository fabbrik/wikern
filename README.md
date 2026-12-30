# Wikern

**A living wiki for any AI agent.**

Wikern is an early-stage knowledge engine for building, maintaining, and querying a persistent, source-backed wiki. It exposes a framework-independent wiki loop and a stdio MCP server, so agents built with Microsoft Agent Framework, Google ADK, LangChain, LangGraph, and other MCP-capable frameworks can share the same knowledge without framework-specific storage.

## The workflow

1. Ingest documents while preserving the original sources.
2. Synthesize wiki pages, connect concepts, and propose updates.
3. Query the wiki with citations back to supporting evidence.
4. Save useful discoveries as durable knowledge.
5. Detect stale claims, missing links, and conflicting sources. *(planned)*

This direction is inspired by [Andrej Karpathy's LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f).

## Current status

**Development preview, not a production-ready service.**

Implemented today:

- A TypeScript monorepo with a Fastify HTTP API, PostgreSQL tenant isolation, append-only page versions, links and graph traversal, audit records, background jobs, and tests.
- A framework-independent wiki loop in `@wikern/wiki`: `ingestWikiSource`, `updateWikiFromSource`, `queryWiki`, and `saveDiscovery`. Raw sources are stored immutably with provenance to exact page versions; queries return version-pinned citations and persist a replayable retrieval receipt.
- A stdio MCP server in `apps/mcp` exposing the loop as tools: `ingest_source`, `update_wiki`, `query_wiki`, `read_page`, `read_version`, `save_discovery`, `list_pages`, `list_sources`, and `read_receipt`.
- HTTP wiki loop and read/list endpoints in `apps/api` (see [HTTP API](#http-api)), using the same tenant-scoped loop, request validation, rate limits, idempotency contract, and error shape.
- Agent bearer authentication and effective-permission authorization shared by the HTTP API and stdio MCP server (`@wikern/identity`): tenant-bound credentials stored only as SHA-256 digests, revocable and rotatable via CLI, per-action scopes (`*`, namespace wildcards, or exact actions), admin-provisioned tenant roles/users with scope grants and role assignments, and a per-tenant authorization epoch bumped with each permission change. Wiki writes are attributed to the authenticated agent. MCP requires the same credential and effective permission check per tool call, re-authenticating each call so revocation or role changes take effect on a running server.
- Tenant-scoped user password authentication and opaque sessions for the HTTP API (ADR 0004): admin-provisioned users with a normalized per-tenant email and local password (Node `crypto.scrypt`), `POST /api/v1/auth/login` issuing a 12-hour `wikern_usr_v1_<tenant-uuid>_<secret>` bearer token stored only as a SHA-256 digest, and `POST /api/v1/auth/logout` revoking only the caller's session. User sessions resolve role-union effective permissions per request (no cache); user-authored wiki writes are attributed as `human`. Password changes revoke all active sessions; login and logouts are audited without storing passwords, hashes, or tokens.

Important limits:

- Default synthesis is deterministic and extractive, not LLM-generated. An LLM-backed `WikiSynthesizer` implementing the seam in `@wikern/agent-platform` can be supplied by a caller, but no provider is bundled.
- Embeddings have a provider interface but no bundled provider, so `query_wiki` currently reports `mode: "lexical"`.
- Framework integrations are not shipped as adapters. Any MCP-capable framework can launch the server and use the tools above.
- Users are admin-provisioned through the worker CLI; there is no self-registration, OIDC/SSO, MFA, email verification, password reset, browser cookie/CSRF UI, or role admin API/UI. MCP remains agent-credential only and does not accept user sessions. Local sessions use fixed 12-hour bearer tokens with no refresh token. Roles and assignments are managed through the worker CLI only, and no built-in roles are seeded. Authorization is action-level and tenant-wide: per-resource ACLs, classification filters, role hierarchy inheritance, permission caching/materialized projections, and widening `UnitOfWork` are not implemented. An agent credential with no role assignments and `*` scope can still call every action in its tenant; once assigned roles, its effective permission is the role union intersected with credential scopes. The gated `ALLOW_HEADER_TENANT` fallback (`x-wikern-tenant-id` on HTTP, `--tenant <uuid>` on MCP) remains local dev/test only, bypasses permission checks, and is refused in production. Do not expose the preview publicly.
- The web package validates configuration; it is not yet a browser UI. Some packages remain placeholders.

The next capabilities — LLM-backed synthesis, maintenance/suggestion workflows, stale/conflict detection, and connectors — are planned, not shipped.

## Wiki loop and MCP server

Run the MCP server with the same environment as the API plus a scoped agent credential. On the host, copy `.env.example` to `.env` first (its `localhost` URLs match the Compose port mappings). The server refuses to start when `WORKER_DATABASE_URL` is set, so use the launcher, which loads `.env` and removes that worker-only credential before starting:

```sh
cp .env.example .env
pnpm identity:issue -- --tenant <tenant-uuid> --agent-name "mcp-agent" --label "mcp" --scope "wiki.*"
WIKERN_AGENT_TOKEN=wikern_v1_... sh apps/mcp/with-env.sh
```

The credential supplies the tenant, agent identity, and credential scopes; malformed, unknown, expired, or revoked tokens refuse startup. Each tool call maps to the same action as the HTTP API (`ingest_source` → `wiki.source.ingest`, `update_wiki` → `wiki.source.apply`, `query_wiki` → `wiki.query`, `save_discovery` → `wiki.discovery.save`, `read_page` → `wiki.page.read`, `read_version` → `wiki.version.read`, `list_pages` → `wiki.page.list`, `list_sources` → `wiki.source.list`, `read_receipt` → `wiki.receipt.read`), returns a `forbidden` tool error when the effective permission set does not allow the action, and re-authenticates and re-resolves permissions on every call so revocation, expiry, or role changes stop an already-running server.

For local development/tests only, the gated `--tenant <uuid>` (and optional `--agent-id <uuid>`) stand-in remains available when `ALLOW_HEADER_TENANT=true`; production configuration refuses that flag. It cannot be combined with `WIKERN_AGENT_TOKEN`.

This is a stdio server: stdout carries newline-delimited JSON-RPC 2.0 messages, diagnostics go to stderr. It implements `initialize`, `ping`, `tools/list`, and `tools/call` over MCP protocol versions `2025-06-18` (default), `2025-03-26`, and `2024-11-05`. Example client configuration:

```json
{
  "mcpServers": {
    "wikern": {
      "command": "sh",
      "args": ["apps/mcp/with-env.sh"],
      "env": { "WIKERN_AGENT_TOKEN": "<token>" }
    }
  }
}
```

Typical loop:

1. `ingest_source` with a title and content → returns a `source.id`.
2. `update_wiki` with that source id → creates or appends an immutable page version, links matching `[[page-slug]]` references, and records provenance.
3. `query_wiki` with a question → returns cited passages (`versionId`, `slug`, body) and a `receiptId`.
4. `read_receipt` later → returns the exact ordered versions that query returned; `read_version` replays any one of them.
5. `save_discovery` → writes a reusable finding back as a versioned page (pass `expectedVersionId` when updating).

MCP calls are tenant-scoped through the same row-level-security transaction context as every other request path. Re-ingesting identical source material is idempotent per tenant, and re-applying an already-linked source to a page is a no-op.

## HTTP API

The Fastify API exposes the same loop at `POST /api/v1/wiki/...`:

| Endpoint | Body | Result |
|---|---|---|
| `/wiki/sources` | `{ title, content, contentType?, uri? }` | Source metadata (`created` distinguishes new vs. deduplicated content) |
| `/wiki/sources/:sourceId/update` | `{ slug? }` | Versioned page, provenance link summary, and synthesizer name |
| `/wiki/query` | `{ query, limit? }` | Version-pinned citations and a persisted `receiptId` |
| `/wiki/discoveries` | `{ slug, title, body, expectedVersionId? }` | Versioned page result |

Read/list parity with the MCP read helpers:

| Endpoint | Result |
|---|---|
| `GET /wiki/pages?limit=` | Current page summaries, most recently updated first |
| `GET /wiki/pages/:slug` | Current page with contributing source summaries, outbound links, and backlinks |
| `GET /wiki/pages/:slug/history?limit=` | Version history newest first, without bodies |
| `GET /wiki/pages/:slug/reachable?depth=` | Pages reachable via current-version links up to depth 0–5 (default 2) |
| `GET /wiki/versions/:versionId` | One exact immutable page version |
| `GET /wiki/sources?limit=` | Source summaries without content bodies, newest first |
| `GET /wiki/receipts/:receiptId` | A stored retrieval receipt with its ordered hits |

The four loop endpoints require an `Idempotency-Key` header; reads are naturally idempotent and do not. Every route validates input through the endpoint contract (also published at `GET /api/v1/openapi.json`). Replays return the original status/body; reuse with different content returns `409 idempotency_key_reuse`. Errors use `{ code, correlationId, retryable }`, with missing or other-tenant resources returning the same padded `404 not_found`.

Authentication endpoints:

| Endpoint | Body | Result |
|---|---|---|
| `POST /auth/login` | `{ tenantId, email, password }` | `{ token, expiresAt, user: { id, name, email } }`; public, IP-keyed auth rate limit (10/min), no idempotency key or replay storage |
| `POST /auth/logout` | none | `204`; requires a user session, revokes only that session; agent credentials get `403 forbidden` |

Non-public endpoints require `Authorization: Bearer <token>`, where the opaque token embeds its tenant id (`wikern_v1_<tenant-uuid>_<secret>` for agent credentials, `wikern_usr_v1_<tenant-uuid>_<secret>` for user sessions). Each protected endpoint contract declares an action (for example `wiki.page.read` or `organization.read`) checked against the resolved effective permission set: an agent with no role assignments uses its credential scopes alone; an agent with role assignments requires both the union of role scopes and the credential scopes to allow the action; a user session uses its role union. Scopes support exact actions, namespace wildcards (`wiki.*`, `wiki.page.*`), and global `*`; wildcard grants are evaluated at decision time rather than flattened. Missing or empty grants return `403 forbidden` in the standard error shape and fail closed. Role/credential changes, session expiry/revocation, and password changes apply on the next request with no cache; the tenant `authorization_epoch` advances in the same transaction as every permission mutation (session creation/revocation does not bump it). In local development, `ALLOW_HEADER_TENANT=true` keeps a gated header fallback (`x-wikern-tenant-id`) for clients/tests; production refuses that flag.

Provision credentials, roles, assignments, and users with worker-role environment variables (same environment as migrations) and a seeded organization/tenant:

```sh
pnpm identity:issue -- --tenant <tenant-uuid> --agent-name "local-agent" --label "dev" --scope "wiki.*,organization.read"
pnpm identity:agent:list -- --tenant <tenant-uuid>
pnpm identity:credential:list -- --tenant <tenant-uuid>
pnpm identity:credential:rotate -- --tenant <tenant-uuid> --credential <credential-uuid> --label "dev-rotated" --scope "wiki.*"
pnpm identity:role:create -- --tenant <tenant-uuid> --name "reader" --scope "wiki.page.read,wiki.page.list"
pnpm identity:role:assign -- --tenant <tenant-uuid> --role <role-uuid> --agent-id <agent-uuid>
pnpm identity:role:set-scopes -- --tenant <tenant-uuid> --role <role-uuid> --scope "wiki.page.read,wiki.page.list"
pnpm identity:role:unassign -- --tenant <tenant-uuid> --role <role-uuid> --agent-id <agent-uuid>
pnpm identity:role:list -- --tenant <tenant-uuid>
pnpm identity:role:delete -- --tenant <tenant-uuid> --role <role-uuid>
pnpm identity:role:assignment:list -- --tenant <tenant-uuid>
pnpm identity:user:create -- --tenant <tenant-uuid> --name "Alice"
pnpm identity:role:assign -- --tenant <tenant-uuid> --role <role-uuid> --user-id <user-uuid>
pnpm identity:user:create -- --tenant <tenant-uuid> --name "Bob" --email "bob@example.com" --password-stdin <<< 'a-long-local-password'
pnpm identity:user:set-password -- --tenant <tenant-uuid> --user-id <user-uuid> --password-stdin <<< 'a-new-long-local-password'
pnpm identity:user:list -- --tenant <tenant-uuid>
pnpm identity:user:session:list -- --tenant <tenant-uuid> --user-id <user-uuid>
pnpm identity:user:session:revoke -- --tenant <tenant-uuid> --user-id <user-uuid>
pnpm identity:revoke -- --tenant <tenant-uuid> --credential <credential-uuid>
```

`identity:issue` prints the token once; only its SHA-256 digest is stored and scopes are stored on the credential. `credential:rotate` atomically locks an active credential in the tenant, issues a replacement with the requested label/scopes/optional expiry, and revokes the previous credential in the same transaction; it prints the new token once (never the old token) and fails without issuing anything for unknown, cross-tenant, or already-revoked credentials. `role:create` requires at least one comma-separated scope; roles have no built-in seed, so operators create them explicitly. Assigning a role to an agent changes its effective permissions from credential-only to role-union ∩ credential-scopes; re-assigning an existing role is idempotent. `role:set-scopes` atomically replaces a role's grants, and `role:unassign` removes one role assignment idempotently (repeating it returns `removed: false` without another epoch bump or audit entry); both changes apply on the next HTTP request or MCP tool call without reissuing tokens. Removing an agent's last role returns it to credential-scope-only behavior per ADR 0003. `agent:list` and `credential:list` print tenant-scoped agents/credential metadata (including revoked/expired timestamps) without token secrets or hashes; `role:list` and `user:list` print tenant-scoped roles/users with the authorization epoch and without secrets; `role:delete` idempotently deletes an unassigned role (bumping the epoch and auditing `role.deleted`), refusing roles that still have agent or user assignments with assignment counts so operators unassign explicitly first; `role:assignment:list` prints all agent/user role assignments (including role names and timestamps) for audit.  `user:session:list` prints a user's session metadata (no token hashes), and `user:session:revoke` revokes all active sessions for that user without changing the password (idempotent, audited as `user.sessions_revoked` only when sessions were revoked). `user:create` creates a tenant identity record; pass `--email` and `--password-stdin` together (passwords are read from stdin, minimum 12 characters, never argv/env/logs) to make the user login-capable. `user:set-password` rotates a password and revokes that user's active sessions. Existing email-less users and users without passwords cannot log in. Pass an agent token or a login session token as `Authorization: Bearer <token>` (no tenant header needed) to call `/api/v1/wiki/...` or `/api/v1/organizations/...` within its effective permissions; pass an agent token as `WIKERN_AGENT_TOKEN` for the stdio MCP server (MCP does not accept user sessions).

## Cross-framework example

`examples/` contains a deterministic demo that drives the same stdio MCP server from two independent framework clients against one tenant:

1. A LangChain/LangGraph process uses `@langchain/mcp-adapters` to discover the Wikern tools and runs a LangGraph graph that ingests two sources and derives linked wiki pages.
2. A Google ADK process uses ADK's `McpToolset` to query the wiki, pin the returned citation to its exact page version, save a discovery page, and verify its retrieval receipt.
3. A fresh LangGraph process reads the discovery written by ADK and the original source provenance and links, proving shared state across frameworks and processes.

Each step is its own OS process launching its own `apps/mcp` server, and every step uses the framework's real MCP client. The steps are scripted rather than LLM-driven, so the demo needs no model credentials; it is an example, not a shipped framework adapter. With the local Postgres and Valkey services running and migrations applied:

```sh
pnpm --filter @wikern/examples demo
```

The demo creates a fresh tenant and prints a JSON summary; pass `--tenant <uuid>` to reuse a seeded tenant (see `demo:seed`). The official MCP TypeScript SDK compatibility check lives in `tests/integration/mcp-official-client.test.ts`.

## Local development

Prerequisites: Node.js 24 or newer, pnpm matching the `packageManager` field, and Docker with Compose v2.

```sh
git clone https://github.com/fabbrik/wikern.git
cd wikern
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

The Compose stack supplies development configuration and runs dependency installation and database migrations. It uses ports 3001 (API), 5432 (PostgreSQL), 6379 (Valkey), and 9000/9001 (object storage). The web service is currently a configuration check, not a listening UI.

| Command | Purpose |
|---|---|
| `pnpm verify` | Architecture checks, type checking, and unit tests |
| `pnpm test:integration` | Integration tests; requires the local stack |
| `WIKERN_AGENT_TOKEN=<token> pnpm --filter @wikern/app-mcp start` | Run the stdio MCP server with environment variables already exported (dev only: add `ALLOW_HEADER_TENANT=true -- --tenant <uuid>`) |
| `WIKERN_AGENT_TOKEN=<token> pnpm --filter @wikern/app-mcp start:env` | Run the stdio MCP server with repo `.env` loaded and `WORKER_DATABASE_URL` removed |
| `pnpm --filter @wikern/examples demo` | Run the deterministic two-framework demo against a local stack |
| `pnpm db:migrate` | Apply migrations using host environment configuration |
| `pnpm identity:issue -- --tenant <uuid> --agent-name <name> --label <label> --scope <scopes>` | Issue a scoped agent bearer credential (worker-role env); prints token once |
| `pnpm identity:role:create -- --tenant <uuid> --name <name> --scope <scopes>` | Create a tenant role with comma-separated action grants |
| `pnpm identity:role:assign -- --tenant <uuid> --role <role-uuid> --agent-id <uuid> \| --user-id <uuid>` | Assign a role to one agent or user (exactly one principal flag) |
| `pnpm identity:role:set-scopes -- --tenant <uuid> --role <role-uuid> --scope <scopes>` | Atomically replace a role's scope grants |
| `pnpm identity:role:unassign -- --tenant <uuid> --role <role-uuid> --agent-id <uuid> \| --user-id <uuid>` | Remove a role assignment (idempotent; exactly one principal flag) |
| `pnpm identity:role:list -- --tenant <uuid>` / `pnpm identity:user:list -- --tenant <uuid>` | List tenant-scoped roles or users with the authorization epoch, without secrets |
| `pnpm identity:role:delete -- --tenant <uuid> --role <uuid>` | Delete an unassigned tenant role idempotently (refuses roles with remaining assignments) |
| `pnpm identity:role:assignment:list -- --tenant <uuid>` | List agent/user role assignments with role names and timestamps |
| `pnpm identity:user:create -- --tenant <uuid> --name <name> [--email <address> --password-stdin]` | Create an admin-provisioned tenant user record; optional email + piped password makes it login-capable |
| `pnpm identity:user:set-password -- --tenant <uuid> --user-id <uuid> --password-stdin` | Set/rotate a user password from stdin and revoke all active sessions |
| `pnpm identity:agent:list -- --tenant <uuid>` / `pnpm identity:credential:list -- --tenant <uuid>` | List tenant-scoped agents or safe credential metadata (no token secrets/hashes) |
| `pnpm identity:user:session:list -- --tenant <uuid> --user-id <uuid>` | List a user's session metadata (no token hashes) |
| `pnpm identity:user:session:revoke -- --tenant <uuid> --user-id <uuid>` | Revoke all active sessions for a user in the tenant (idempotent; audited only when rows revoked) |
| `pnpm identity:credential:rotate -- --tenant <uuid> --credential <uuid> --label <label> --scope <scopes> [--expires-at <iso>]` | Atomically rotate an active agent credential: issue a replacement and revoke the previous token (worker-role env) |
| `pnpm identity:revoke -- --tenant <uuid> --credential <uuid>` | Revoke an agent credential |
| `pnpm dev:down` | Stop the local stack and preserve volumes |
| `pnpm dev:clean` | Stop the stack and delete its data volumes |

## Source layout

```text
apps/             API, worker, MCP stdio server, and web foundation
packages/         Wiki loop, knowledge, retrieval, ingestion, synthesis, identity, audit, and supporting modules
migrations/       Forward-only database migrations
infrastructure/   Docker environment and architecture checks
examples/         Deterministic cross-framework MCP demo (LangGraph and Google ADK)
tests/            Unit and integration tests
docs/             Context, architecture, code map, conventions, tests, ADRs, stories, runbooks
.ai/              Task state, workflows, templates, model routing, token policy, metrics
docs/runbooks/    Operational notes, including planned subsystem limitations
```

This repository starts from a source snapshot. Local agent tooling, private planning artifacts, development caches, and the previous repository's history are excluded.

## Contributing and licensing

Wikern is licensed under the [Apache License, Version 2.0](LICENSE). Third-party dependencies retain their respective licenses. See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute.
