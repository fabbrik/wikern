# Architecture

This is the on-demand architecture reference for Wikern. The authoritative rule enforcement is `infrastructure/ci/check-architecture.ts`; when this document and the check disagree, fix the mismatch deliberately.

## System shape

- **Monorepo:** pnpm workspace with `apps/*`, `packages/*`, `examples`.
- **Surfaces:** `apps/api` (Fastify HTTP), `apps/mcp` (stdio MCP JSON-RPC tools server), `apps/worker` (pg-boss/outbox jobs), `apps/web` (config/RLS validation only).
- **Core composition:** `@wikern/wiki` owns no tables; it composes `@wikern/ingestion`, `@wikern/agent-platform` (synthesis seam), `@wikern/knowledge` (append-only pages/links), and `@wikern/retrieval` (search + receipts) inside a caller-provided `UnitOfWork`.
- **Thin surfaces:** MCP/API validate input and perform reads; domain packages are the single writers of their tables/entities. HTTP routes delegate to `@wikern/wiki` for writes and to domain read helpers for pages/versions/sources/receipts, mapping domain errors to the standard error shape. Non-public HTTP routes resolve a tenant/principal and its effective permission set via `apps/api/src/auth.ts` (agent bearer credential in `agent_credential` or user bearer session in `user_session`, each enriched with roles/epoch, or gated dev header fallback) before opening `withTenant`; `/auth/login` and `/auth/logout` are contract routes in `apps/api/src/routes/auth.ts`. MCP authenticates `WIKERN_AGENT_TOKEN` at startup and re-authenticates and re-resolves effective permissions on every tool call via `apps/mcp/src/auth.ts` before touching data; MCP accepts agent credentials only.

## Invariants and enforcement

| ID (as referenced in code) | Rule | Enforcement |
|---|---|---|
| AD-10 | Allowed write-dependency edges only; no cycles; `shared` importable by all; `audit` and `billing` leaves | `ALLOWED_EDGES` + cycle check in `infrastructure/ci/check-architecture.ts` |
| NFR-34 | `process.env` read only in `packages/shared/src/config.ts` | architecture check; `loadConfig(role)` validates and freezes config |
| AD-5 | Every table has `tenant_id`, ENABLE + FORCE RLS, and a tenant policy; tenant context set via parameterized `set_config`/`withTenant` | architecture check + migration patterns (`migrations/README.md`) |
| AD-6 | Request-path processes (`api`, `web`, `mcp`) must not receive `WORKER_DATABASE_URL`; only worker may bypass RLS | `loadConfig` rejects worker URL for non-worker roles; startup `assertCannotBypassRls` on request paths; worker is separate |
| AD-9 | Each domain package is sole writer of its entities/tables | package boundaries + architecture edges; see `docs/CODE_MAP.md` |
| — | Append-only page versions and evidence/sources/receipts | database triggers in migrations `0010`, `0012`; write APIs only append |

## Data flow: wiki, HTTP API and MCP

```text
MCP client (LangGraph / Google ADK / official SDK / any MCP client)
  -> stdio JSON-RPC (apps/mcp: initialize, ping, tools/list, tools/call)
HTTP client
  -> Fastify contract (apps/api routes/wiki.ts: validation, idempotency, rate limits)
     -> @wikern/wiki (one transaction via withTenant)
        ingestWikiSource  -> @wikern/ingestion (source)
        updateWikiFromSource -> @wikern/agent-platform draft -> @wikern/knowledge (page/version/link) + provenance(source_page)
        queryWiki         -> @wikern/retrieval (lexical/semantic search) + receipt (retrieval_receipt/_hit)
        saveDiscovery     -> @wikern/knowledge versioned page
```

- **Configuration:** `apps/mcp/src/main.ts` loads role `mcp`, asserts RLS non-bypass, and authenticates `WIKERN_AGENT_TOKEN` (role `mcp` only) through `apps/mcp/src/auth.ts`; malformed/unknown/expired/revoked credentials refuse startup, and each tool call re-authenticates, resolves the effective permission set, and checks the tool's action. Dev/test `--tenant <uuid>` (optional `--agent-id`) is accepted only with `ALLOW_HEADER_TENANT=true` and cannot be combined with a credential; production refuses the flag. `apps/mcp/with-env.sh` loads `.env` and deliberately unsets `WORKER_DATABASE_URL`. `apps/api` uses role `api` config; `registerEndpoint` preHandler enforces rate limits (the `auth` bucket keyed by peer IP) and calls `authorizeContractRequest` on every non-public route (bearer token dispatched by `wikern_usr_v1_` session vs `wikern_v1_` agent prefix → tenant id parsed → `withTenant` → hashed lookup → effective-permission resolution and action check; or `ALLOW_HEADER_TENANT` dev fallback), stores `request.wikernPrincipal`, and handlers read it via `requirePrincipal`. Login/logout are public/session routes with `idempotency: 'not-required'`/`natural` and `authorization: 'none'`/`authenticated`. `pnpm identity:issue`/`identity:revoke`/`identity:credential:rotate`/`identity:agent:list`/`identity:credential:list`/`identity:role:create`/`identity:role:assign`/`identity:role:set-scopes`/`identity:role:unassign`/`identity:role:list`/`identity:role:delete`/`identity:role:assignment:list`/`identity:user:create`/`identity:user:set-password`/`identity:user:list`/`identity:user:session:list`/`identity:user:session:revoke` run in `apps/worker/src/identity-cli.ts` using worker-role environment but connect with the RLS-respecting `DATABASE_URL` inside `withTenant`.
- **Transactions:** wiki operations take a `UnitOfWork`; surfaces must not open separate transactions per step and call it the same loop.
- **Citations/receipts:** query hits name page `versionId`s; receipts record ordered hits and mode (`lexical` until an embedder is provided) so a cited answer can be replayed.

## Data model and migrations

- Forward-only SQL migrations in `migrations/` (applied by `pnpm db:migrate` under worker role with advisory lock; never edit shipped files).
- Core tables include organizations/tenant baseline, outbox, audit ledger/chain/retention, idempotency, usage, pages/versions/links, search/embeddings, sources/source_page, retrieval receipts/hits, and identity tables (`agent`, `agent_credential`, `app_user` with optional canonical email, `user_password`, `user_session`, `role`, `role_scope`, `agent_role`, `user_role`, one row per tenant in `authorization_epoch`).
- Append-only trigger pattern: reject UPDATE and top-level DELETE with `restrict_violation`; allow cascade deletes from owning records where designed (`evidence_is_append_only` + `pg_trigger_depth()`).
- Markdown/JSON content is stored by value; source content digest is unique per tenant for idempotent ingestion.

## Security boundaries

- Agent and user authentication/authorization are enforced on non-public HTTP routes; MCP tool calls authenticate agent credentials only. Both use tenant-bound hashed bearer tokens and effective permission sets (ADR 0003/0004): an agent with no role assignments uses credential scopes alone; an agent with role assignments requires both role-union and credential scopes to allow the action; a user session uses its role union; wildcards (`*`, `prefix.*`, exact) evaluate via `allowsAction` at decision time; empty grants fail closed. `@wikern/identity` owns admin-provisioned users/roles/scope grants/assignments/passwords/sessions and resolves `{ principal, authorizationEpoch, allows }` inside the existing tenant transaction; every permission mutation bumps the tenant epoch in the same transaction (session creation/revocation does not). Login exposes a uniform dummy-scrypt failure path for unknown tenant/email/password-less/wrong-password attempts, stores only session token SHA-256 digests, and has an IP-keyed auth rate limit; logout revokes only the caller's session; operators can inspect safe credential/session metadata, atomically rotate an active agent credential (issue replacement + revoke old in one transaction), and revoke all active sessions for a user via worker CLI without changing the password. No token hashes or plaintext are ever listed. User sessions attribute wiki writes as `human` (`author_type: 'human'`, audit actor `user`) while agent credentials retain agent attribution. MCP re-authenticates and re-resolves per call so revocation/expiry/role changes stop a running server. The dev fallback is gated by `ALLOW_HEADER_TENANT` (refused in production) and bypasses permission checks locally: `x-wikern-tenant-id` on HTTP and `--tenant` on MCP. OIDC/SSO, password reset/MFA, browser cookie/CSRF UI, role admin API/UI, per-resource ACLs, and permission caching remain future work. Keep the development service on a trusted local machine; the preview is not production-ready.
- Never log credentials/PII; structured JSON logs with redaction; correlation/trace headers exist.
- Do not weaken RLS, append-only triggers, idempotency, rate limits, or SSRF/secrets helpers to make a change pass.
- Development Compose credentials are public development-only values; never expose the stack to the internet.

## Deliberate seams and current limits

- **Synthesis seam:** `WikiSynthesizer` interface in `@wikern/agent-platform`; default is deterministic `extractiveSynthesizer`; no LLM provider bundled.
- **Embedding seam:** `Embedder` interface in `@wikern/retrieval`; no production provider bundled; lexical fallback is explicit and reported.
- **Framework neutrality:** examples use MCP clients, not framework integrations baked into core; framework-specific adapters are planned.
- **Web:** configuration/RLS validator only; no Next.js UI yet.
- **Outbox/worker consumers:** composition root registers consumers; projection consumers are future work.
- **Identity/permissions:** `app_user`/users/roles/assignments/epoch exist and resolve action-level effective permissions; HTTP user password auth and 12-hour opaque sessions exist (ADR 0004), while per-resource ACL filtering, OIDC/SSO, and permission caching remain deferred, so `UnitOfWork` still carries only `tenantId` and authorization remains at HTTP/MCP surfaces.

## Decision records

See `docs/adr/` for standalone ADRs added by the lean framework. Historical AD-5/6/9/10 identifiers are referenced in source comments and runbooks; no standalone source ADR set existed in this snapshot. Follow `docs/adr/0001-bmad-lean-framework.md` and the ADR template when changing architecture.
