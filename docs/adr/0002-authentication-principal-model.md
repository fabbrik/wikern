# ADR 0002 — Authenticate request principals with tenant-bound hashed credentials

- **Status:** Accepted (Stages 1–3 implemented in STORY-0005/STORY-0006/STORY-0007; users/roles/effective permissions added by ADR 0003/STORY-0008; HTTP user password login/sessions added by ADR 0004/STORY-0009; CLI agent/credential inspection added by STORY-0011; CLI credential rotation added by STORY-0013; OIDC/SSO and per-resource ACLs remain planned)
- **Date:** 2026-12-29
- **Deciders:** Repository maintainer(s) (approved Stage 1 via "continue" with recommended defaults; Stage 2 and Stage 3 implemented as subsequent slices)
- **Related:** `apps/api/src/auth.ts`, `apps/api/src/contract.ts`, `apps/api/src/controls.ts`, `apps/mcp/src/auth.ts`, `packages/identity`, `migrations/0013_identity_credentials.sql`, `migrations/0014_credential_scopes.sql`, `docs/ARCHITECTURE.md`, `docs/PRD.md`, `docs/stories/STORY-0005-agent-bearer-auth.md`, `docs/stories/STORY-0006-scoped-authorization.md`, `docs/stories/STORY-0007-mcp-credential-auth.md`

## Context

- At decision time HTTP endpoints resolved the tenant from `X-Wikern-Tenant-Id` only when `ALLOW_HEADER_TENANT=true`; `loadConfig` refuses that flag in production. MCP took `--tenant <uuid>` at launch. Both were explicitly temporary stand-ins and neither surface was safe to expose publicly. (Stages 1–3 below replace these with credentials on both surfaces while keeping the gated dev fallback.)
- `apps/api/src/controls.ts` marks `auth` and `authorization` as unenforced (owned by planned Story 2.3 / Story 3.2). Every non-public endpoint declares `auth: 'session'` and an authorization rule, but only validation, idempotency, and rate limits are enforced today.
- `@wikern/identity` is a placeholder boundary and no identity/credential tables exist in migrations `0001`–`0012`.
- Request-path credentials (`wikern_app`) are RLS-constrained and may not bypass tenant isolation (AD-5/AD-6). Resolving a credential therefore needs a tenant context before any row lookup, without creating an unscoped credential table.

## Proposed decision

Implement authentication in bounded stages, starting with agent API credentials owned by `@wikern/identity`.

1. **Identity schema owned by `@wikern/identity`** (new forward migration, every table tenant-scoped with ENABLE + FORCE RLS and a tenant policy):
   - `agent` (id, tenant_id, name, created_at) for the acting agent principal.
   - `agent_credential` (id, tenant_id, agent_id, label, token_hash, expires_at, revoked_at, created_at) with unique `(tenant_id, token_hash)`. Only the digest is stored; plaintext is returned once at issuance.
   - Credential issuance/revocation writes audit entries via `@wikern/audit` inside the same transaction. Credentials are revocable, not silently deleted.
2. **Opaque tenant-bound token format:** e.g. `wikern_v1_<tenant-uuid>_<base64url(32 random bytes)>`. The tenant id is not a secret; it lets the request path open `withTenant(pool, tenantId)` before hashing/looking up the secret. An invalid/unknown/revoked/expired credential always yields the standard `401 unauthenticated` shape with a uniform path (no tenant existence oracle beyond the caller-supplied id).
3. **HTTP authentication flow:** protected routes require `Authorization: Bearer <token>` in production. A valid credential yields a request principal `{ tenantId, actorType: 'agent', actorId, credentialId }`; handlers use that tenant and agent id (wiki writes attribute to the real agent instead of `DEFAULT_AGENT_ID`). A conflicting tenant header is rejected rather than silently trusted. `ALLOW_HEADER_TENANT` remains a development/test-only stand-in, still refused in production.
4. **Control honesty:** flip `CONTROL_STATUS.auth.enforced` to true only after every non-public route enforces credential resolution through one shared path. Keep `authorization` marked unenforced until effective permissions/scopes are enforced (Story 3.2), or explicitly include credential scopes in the same story if approved.
5. **Provisioning:** an explicit local/admin CLI issues and revokes credentials (using worker/admin database capability, with audit); no unauthenticated bootstrap endpoint is exposed. Token plaintext is printed once and never logged.
6. **MCP follow-up:** after HTTP enforcement, `apps/mcp` accepts the same credential (via launcher/environment) and treats `--tenant` as a development-only stand-in.

## Consequences

### Positive

- Removes the authorization bypass from production request paths and gives each agent a real, revocable identity with an audit trail.
- Keeps RLS intact: no unscoped credential lookup table and no request-path RLS bypass.
- Supports deterministic tests for missing/invalid/revoked/expired/cross-tenant credentials and preserves the single error shape.

### Negative / risks

- One extra credential lookup per authenticated request; requires careful uniform 401 timing/body behavior.
- Adds a migration, `api -> identity` dependency edge, credential lifecycle/provisioning tooling, and test/setup updates.
- Tenant id is visible in token strings; it is not treated as a secret, but logs must still avoid full tokens.

### Neutral

- Opaque DB-backed credentials are simpler to revoke than stateless JWTs but require database availability for authentication.

## Alternatives considered

- **Keep header/CLI tenant trust:** rejected — complete authorization bypass.
- **Signed stateless JWT:** deferred — requires secret/key management and revocation design; opaque credentials provide instant revocation with existing Postgres.
- **External OIDC/identity provider:** deferred — external dependency and configuration not needed for first-party agents; can be added as an adapter later.
- **Single unscoped credential lookup table:** rejected — violates tenant-scoped table/RLS policy.

## Resolved Stage 1 decisions

1. Opaque tenant-bound agent credentials accepted (OIDC/JWT deferred).
2. Provisioning is a worker-environment CLI (`pnpm identity:issue` / `pnpm identity:revoke`) connecting with `DATABASE_URL` inside `withTenant`; it writes audit entries and prints the token once.
3. Stage 1 kept authorization pending; Stage 2 later enforced endpoint authorization with credential scopes (`CONTROL_STATUS.authorization=true`), while full user/role/ACL models remain future work.
4. MCP credential support was scoped as the Stage 3 follow-up (implemented in STORY-0007 below); until then MCP used `--tenant` locally and must not be exposed publicly.

## Implemented Stage 1 evidence

- Migration `0013_identity_credentials.sql` creates `agent` and `agent_credential` with forced RLS and hashed token storage.
- `@wikern/identity` exposes `createAgent`, `issueCredential`, `authenticateCredential`, `revokeCredential`, and token helpers; `apps/api/src/auth.ts` enforces bearer auth with the gated header fallback; all non-public organization and wiki routes resolve principals through it.
- Unit tests `tests/unit/identity-credentials.test.ts` and integration `tests/integration/auth.test.ts` cover token parsing, hashed storage, expiry/revocation, cross-tenant denial, bearer-authorized loop attribution, and CLI provisioning. `pnpm verify` and targeted Compose-network integration suites pass.

## Stage 2 implemented — credential scope authorization (STORY-0006)

- Migration `0014_credential_scopes.sql` adds `scopes text[] NOT NULL DEFAULT '{}'` to `agent_credential`; existing credentials default to empty scopes and fail closed for protected actions until reissued.
- `@wikern/identity` requires a non-empty validated scope list at issuance (exact action, namespace `prefix.*`, or `*`), stores/dedupes it, returns it with authentication, and exposes `allowsAction`.
- `registerEndpoint` preHandler calls `authorizeContractRequest` for every non-public route: it resolves the principal, checks the contract's `authorization.action` against credential scopes, returns standard `403 forbidden` on denial, and stores `request.wikernPrincipal` for handlers. Legacy empty-scope credentials authenticate but are denied.
- `CONTROL_STATUS.authorization` is enforced with `registerEnforcement('authorization')` adjacent to enforcement in `apps/api/src/auth.ts`. The gated dev header fallback bypasses scope checks locally (and remains refused in production).
- Dev header fallback bypass and users/sessions/roles remained future work at this stage; MCP credential auth was completed in Stage 3 below, admin-provisioned users/roles/effective permission sets/authorization epochs were added by ADR 0003/STORY-0008, and HTTP user password login/sessions were added by ADR 0004/STORY-0009. OIDC/SSO, per-resource ACLs, role admin API/UI, and permission caching remain future work.
- Evidence: unit `identity-credentials.test.ts` (scope matching) and composition/control tests; integration `auth.test.ts` covers scoped allow/deny, namespace/global wildcards, CLI `--scope`, and legacy empty scopes fail closed; `pnpm verify` and targeted Compose-network integration pass.
- Follow-up implemented in STORY-0011: `@wikern/identity` `listAgents`/`listCredentials` and worker CLI `identity:agent:list`/`identity:credential:list` expose tenant-scoped agent/credential metadata (including revoked/expired timestamps) without token plaintext or hashes, so operators can find credential ids to revoke.
- Follow-up implemented in STORY-0013: `rotateCredential(uow, credentialId, { label, scopes, expiresAt? })` locks the tenant-scoped credential row, rejects unknown/cross-tenant (`CredentialNotFoundError`) and already-revoked (`CredentialNotActiveError`) targets, then issues a replacement and revokes the old credential in the same transaction using existing issue/revoke audit (`credential.issued`/`credential.revoked`) and epoch semantics. Worker CLI `identity:credential:rotate` prints the new token once without exposing the old token or hashes. There is still no credential admin HTTP API/UI.

## Stage 3 implemented — MCP credential authentication and tool scopes (STORY-0007)

- `loadConfig('mcp')` exposes optional `WIKERN_AGENT_TOKEN` (no other role exposes it; whitespace/empty ignored). `apps/mcp/src/auth.ts` resolves the credential inside `withTenant` before serving; malformed, unknown, expired, or revoked credentials refuse startup; the credential supplies tenant and agent (page authorship) and cannot be combined with `--tenant`/`--agent-id`.
- Every MCP tool maps to the same action vocabulary as the HTTP contracts (`wiki.source.ingest`, `wiki.source.apply`, `wiki.query`, `wiki.discovery.save`, `wiki.page.list`, `wiki.page.read`, `wiki.version.read`, `wiki.source.list`, `wiki.receipt.read`). Calls lacking the scope return a `forbidden` tool error.
- Each tool call re-authenticates the credential and rechecks scopes before running, so revocation/expiry takes effect on a running server; a mid-session revocation returns `unauthenticated`.
- `--tenant` (and optional `--agent-id`) is accepted only with `ALLOW_HEADER_TENANT=true` (local dev/test; production refuses the flag), matching the gated HTTP header fallback. Examples and existing tests use that dev flag explicitly.
- Evidence: unit `tests/unit/mcp-auth.test.ts` (mapping, wildcard/deny, startup refusal, per-call re-auth wiring) and config tests; integration `tests/integration/mcp-auth.test.ts` (credential startup, scoped allow/deny, wildcard, authorship, revocation mid-session, invalid/expired/revoked/conflict refusal, dev fallback); existing `wiki-loop`/`mcp-official-client`/`auth` suites pass; `pnpm verify` passes.

## Validation / follow-up

- Follow-up: OIDC/SSO, password reset/MFA, browser cookie/CSRF UI, per-resource ACLs, role/credential admin HTTP API/UI, permission caching/projection fencing, and removing the development header/`--tenant` stand-in once clients/tests migrate. CLI credential rotation is implemented in STORY-0013. MCP credential support is complete (Stage 3); admin-provisioned users/roles/effective permission resolution/authorization epoch are implemented in ADR 0003/STORY-0008, with enforcement now consuming effective permission sets rather than raw credential scopes. HTTP user password authentication and opaque sessions were added by ADR 0004/STORY-0009 (MCP remains agent-credential only).
