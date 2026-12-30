# ADR 0004 — Tenant-scoped user password authentication and opaque sessions

- **Status:** Accepted and implemented in STORY-0009 — approved 2026-12-30 via maintainer instruction to continue development with all five recommended defaults
- **Date:** 2026-12-30
- **Deciders:** Repository maintainer(s)
- **Related:** `docs/adr/0002-authentication-principal-model.md`, `docs/adr/0003-users-roles-effective-permissions.md`, `docs/stories/STORY-0009-user-authentication-sessions.md`, `packages/identity`, `apps/api/src/auth.ts`, `apps/api/src/contract.ts`, `apps/worker/src/identity-cli.ts`, `migrations/0015_roles_effective_permissions.sql`, `migrations/0016_user_auth_sessions.sql`, `docs/ARCHITECTURE.md`, `docs/PRD.md`, README

## Context

- ADR 0002/0003 authenticate agents with tenant-bound hashed bearer credentials and authorize HTTP/MCP actions against effective permission sets. `app_user` records, roles, role assignments, and `authorization_epoch` exist (migration `0015`), but users cannot authenticate: there is no email, password, session, login, or logout support.
- `app_user` currently stores only `id`, `tenant_id`, `name`, `created_at`. Login requires a non-secret identifier plus a password verifier; sessions require a tenant-scoped table and a request-path principal type.
- Tenant isolation is enforced by RLS with `tenant_id` only (AD-5). The request path has no `BYPASSRLS` and no unscoped lookup table; agent tokens embed their tenant id so `withTenant` is opened before hashed lookup (ADR 0002). User login and sessions must preserve that pattern rather than adding a cross-tenant lookup table.
- The HTTP contract requires every endpoint to declare authentication, authorization, schemas, validation, errors, idempotency, rate limits, and audit behavior. The existing idempotency modes do not fit login: login creates auth artifacts, retries are harmless, and the response contains a session secret that must not be stored in `idempotency_key`. Existing `AuthorizationRule` also has no way to express a self-service endpoint like logout that only requires an authenticated principal.
- MCP is stdio and agent-credential based (`WIKERN_AGENT_TOKEN`); browser UI, cookies, OIDC/SSO, self-registration, per-resource ACLs, role admin API/UI, and permission caching remain separate work.
- The gated `ALLOW_HEADER_TENANT` dev fallback remains local/test-only and refused in production; this decision does not remove it.

## Decision

Add local password authentication and revocable opaque bearer sessions for admin-provisioned `app_user` records, owned by `@wikern/identity`, enforced by the HTTP contract/auth path, and provisioned through the worker identity CLI. No MCP, role-model, ACL, or dev-fallback changes in this slice.

### 1. Data model (tenant-scoped, forced RLS)

One forward migration (`0016`) with all new tables using `ENABLE` + `FORCE ROW LEVEL SECURITY` and the standard `tenant_isolation` policy (tenant id only; no ACL predicates):

- `app_user` gains nullable `email text` (existing email-less rows remain valid and non-login until provisioned). Normalized form is trimmed lowercase; application validation enforces non-empty, length bounds, and canonical lowercase. A partial unique index on `(tenant_id, lower(email)) WHERE email IS NOT NULL` enforces per-tenant uniqueness without a cross-tenant lookup table.
- `user_password` — one row per user: `tenant_id`, `user_id`, `password_hash` (encoded scrypt verifier with salt/parameters), `updated_at`. Primary key `(tenant_id, user_id)`; composite FK to `app_user (tenant_id, id)` `ON DELETE CASCADE`.
- `user_session` — `id uuid PRIMARY KEY`, `tenant_id`, `user_id`, `token_hash text NOT NULL`, `created_at`, `expires_at`, `revoked_at`. Unique `(tenant_id, token_hash)`; composite FK to `app_user (tenant_id, id)` `ON DELETE CASCADE`; `CHECK (expires_at > created_at)`. Index `(tenant_id, user_id)` for revoking a user's sessions.

`@wikern/identity` remains the sole writer (AD-9). Existing email-less users and users without `user_password` cannot log in and fail closed.

### 2. Password authentication

- Admin-provisioned local passwords only. Email is the login identifier, normalized (`trim` + lowercase) and unique per tenant. Passwords are bounded (minimum 12, maximum 1024 characters) and hashed with Node built-in `crypto.scrypt` (`N=16384, r=8, p=1`, 16-byte random salt, 64-byte key) into a self-describing encoded string so parameters can be raised later. Verification uses `timingSafeEqual`.
- Unknown tenant, unknown email, email-less user, and user without a password verifier all execute a dummy scrypt verification and return the same standard `401 unauthenticated` shape as a wrong password; no field/tenant/user existence oracle and no distinct error codes.
- `@wikern/identity` exposes `setUserPassword` (hash upsert), `verifyUserPassword`/`authenticateUserPassword`, and extends `createUser` with optional validated email (`UserEmailConflictError` on per-tenant duplicate). Setting or changing a password revokes all active sessions for that user in the same transaction and writes audit events (`user.password_updated`, plus session revocations); password hashes and plaintext passwords are never audited or logged.
- Worker CLI keeps existing `identity:user:create --tenant --name` behavior and adds optional `--email` plus `--password-stdin` (both required together for a login-capable user; password read from stdin, never argv/env/logs). Add `identity:user:set-password --tenant <uuid> --user-id <uuid> --password-stdin` to set/rotate a password and revoke that user's sessions. No default users or seeded roles.

### 3. Session model and request authentication

- Session tokens use the opaque tenant-bound form `wikern_usr_v1_<tenant-uuid>_<43-char base64url secret>` (32 random bytes; distinct prefix from agent credential `wikern_v1_`). Only the SHA-256 digest of the secret is stored. The visible tenant id lets the request path open `withTenant` before hashed lookup, preserving RLS and avoiding any unscoped table.
- Sessions have a fixed 12-hour lifetime from creation (an identity constant; no new env var) with no sliding renewal or refresh token in this slice. Each authentication checks the session row exists in the caller's tenant, is not revoked, is unexpired, and that the user still exists. Any failure maps to `401 unauthenticated`; never fall back to another principal or default allow.
- `POST /api/v1/auth/login` (public) verifies `{ tenantId, email, password }`, creates a session, and returns `{ token, expiresAt, user: { id, name, email } }`. The token is shown once and never logged/audited. Login failures use the uniform standard `401 unauthenticated`; validation failures use the standard `400 invalid_request`; rate limiting uses a dedicated `auth` bucket keyed by peer address (not the caller-controlled tenant header).
- `POST /api/v1/auth/logout` requires an authenticated user session; it revokes only the caller's session and audits `user.logout` on the first revocation. Agent credentials get `403 forbidden` from logout (the endpoint is for user sessions). Revocation is idempotent at the identity seam (`revokeUserSession` returns an already-revoked row without a second audit entry); over HTTP, a revoked or expired token no longer authenticates, so replaying logout with it returns the standard `401 unauthenticated`.
- `apps/api/src/auth.ts` dispatches `Authorization: Bearer` tokens by prefix, authenticates the session inside `withTenant`, and resolves effective permissions with the existing `resolveEffectivePermissionSet({ kind: 'user', userId })` (role union; empty grants fail closed). `RequestPrincipal` gains a `user_session` mode carrying `sessionId`, `authorizationEpoch`, and `permissions`; action checks use the same `permissions.allows(action)` rule as agent credentials, and denied actions keep `403 forbidden`. Session creation/revocation does not bump `authorization_epoch` (only permission mutations do); role changes take effect on the next request because nothing is cached.
- User-session writes that record authorship (wiki sources/page versions/discoveries) attribute to the human actor (`author_type: 'human'`, `author_id: userId`, audit actor type `user`) rather than masquerading as an agent. Surface/loop inputs accept an actor while keeping existing agent/default behavior unchanged.

### 4. Contract additions

- Add `IdempotencyMode` value `'not-required'` for login: an unsafe operation whose duplicate execution is acceptable and whose response must not be stored for replay. `registerEndpoint` performs no key requirement or replay storage for it. Existing modes and routes are unchanged.
- Add `AuthorizationRule` value `'authenticated'` for endpoints that only require a valid resolved principal (logout); handlers enforce any narrower principal type. Existing `none` and action rules are unchanged.
- Login/logout declare complete contracts (schemas, errors, rate limits, audit behavior, response schemas). Logout is naturally idempotent (`natural`); login is `not-required`.

### 5. Explicit non-goals

- No OIDC/SSO, MFA, email verification, password reset/forgot-password, self-registration, or browser cookies/CSRF sessions.
- No user/role/credential admin HTTP API or UI (CLI only, including CLI credential rotation added by STORY-0013), no MCP user-session support (MCP remains agent credential only).
- No per-resource ACLs/spaces/collections, classification filters, role hierarchy, permission caching/projections, `UnitOfWork` widening, or removal of the gated dev fallback.
- No new runtime dependencies or environment variables; no changes to RLS policies beyond adding the two new tenant tables.

## Consequences

### Positive

- Admin-provisioned users get real revocable authentication on the HTTP API with existing role-based effective permissions, and human-authored writes are attributed honestly.
- Preserves tenant-only RLS and the request-path pattern proven for agent credentials: no unscoped credential table, no RLS bypass, token secrets stored only as hashes.
- Uniform login failure, bounded scrypt cost, no token persistence in idempotency storage, and same-transaction session revocation on password change.
- Small, additive migration/contract changes that keep existing agent credentials, MCP, roles, and dev fallback behavior intact.

### Negative / risks

- Adds scrypt cost to login (intentionally expensive; dummy verification also costs one scrypt) and extra session lookup/resolution queries per authenticated request; acceptable at preview scale and intentionally uncached.
- Fixed 12-hour sessions with no refresh require re-login; this slice had no logout-all/admin session revoke command beyond password change, later addressed for local operators by STORY-0011 `identity:user:session:revoke` (CLI only; no admin API/UI).
- Local passwords add password storage/verification responsibility even with scrypt; OIDC/SSO is not available yet, and email-less existing users remain unable to log in until provisioned.
- A new migration and two new contract modes touch security-sensitive request paths; tests must cover expiry/revocation, cross-tenant isolation, uniform failures, and role changes mid-session.
- `'not-required'`/`'authenticated'` must remain narrowly scoped so future unsafe or self-service endpoints do not silently bypass key/authorization checks.

### Neutral

- Sessions are opaque DB-backed bearer tokens rather than JWTs or cookies; browser UI can layer cookie transport later without changing the session table.
- Per-tenant email uniqueness means the same email may exist in different tenants; login body carries the tenant id (like agent tokens and other tenant-scoped APIs).
- Existing `app_user` rows stay email-less; no automatic backfill.

## Alternatives considered

- **OIDC/SSO first:** deferred — adds external provider/config dependency before first-party login exists; can be added later as an identity adapter alongside local passwords.
- **Stateless signed JWT sessions:** rejected for this slice — requires key management/rotation and a revocation strategy; opaque DB sessions match the agent-credential pattern and revoke immediately.
- **HttpOnly cookie sessions + CSRF tokens:** deferred — there is no browser UI; bearer tokens match existing HTTP/MCP client conventions and avoid CSRF surface. Cookie transport can be added later over the same server-side session rows.
- **Reuse `agent_credential` for users:** rejected — polymorphic principal ids cannot use real composite FKs and would blur agent/user semantics, token prefixes, and attribution.
- **Store session token plaintext or reversible ciphertext:** rejected — only a SHA-256 digest is needed for high-entropy opaque tokens.
- **New password-hashing dependency (bcrypt/argon2):** avoided — Node built-in `crypto.scrypt` is available without dependency changes; encoded parameter fields allow future upgrades.
- **Sliding sessions / refresh tokens:** deferred — fixed expiry is simpler and bounded; re-login is acceptable for the preview.
- **Globally unique email:** rejected — would require a cross-tenant/unscoped lookup path that conflicts with AD-5/tenant isolation.
- **Use `idempotency: 'key-required'` for login:** rejected — replay storage would persist the session token in `idempotency_key`, and clients should not need idempotency keys to authenticate.
- **Grant logout via a normal action scope:** rejected — logout is a self-service action on the caller's own session and should not require operators to add a special scope to every role.

## Approval questions (recommended defaults)

**Approved 2026-12-30:** Maintainer instructed "commit, push and continue with development" after reviewing this draft, adopting all five recommended defaults below. Implementation proceeded in STORY-0009.

1. **Local password auth first:** admin-provisioned users with local email/password (scrypt), OIDC/SSO/password reset deferred (recommended). Alternative: OIDC-first external provider.
2. **Session transport and lifetime:** opaque tenant-bound sessions sent as `Authorization: Bearer` tokens, fixed 12-hour expiry, logout + password-change revocation, no refresh token (recommended). Alternative: cookies+CSRF or shorter/longer/refreshable sessions.
3. **Tenant-scoped identity:** email unique per tenant, login body includes `tenantId`, existing email-less users stay non-login until provisioned (recommended). Alternative: global email lookup table.
4. **CLI provisioning:** keep `user:create --name`; optional `--email` + `--password-stdin` together; add `user:set-password --password-stdin` revoking all sessions (recommended). Alternative: required email/password at create or password via argv/env.
5. **Contract and surface scope:** add `'not-required'` idempotency mode for login and `'authenticated'` authorization rule for logout; MCP remains agent-credential-only; human-authored wiki writes attribute as `human` (recommended). Alternative: keep contract modes unchanged via key-required login or grant a logout scope.

## Implemented evidence (STORY-0009)

- `migrations/0016_user_auth_sessions.sql` adds nullable canonical `app_user.email` with a per-tenant partial unique index, `user_password`, and `user_session` with composite tenant FKs, checks, indexes, forced RLS, and tenant-only `tenant_isolation` policies; applied locally as migration 16/16. Architecture check reports 27 migration tables tenant-scoped with forced RLS/policies.
- `packages/identity/src/internal/user-auth.ts` implements scrypt hash/verify (encoded parameters/salt, bounds-checked parser, `timingSafeEqual`), uniform dummy verification for missing credentials, `wikern_usr_v1_<tenant-uuid>_<secret>` session tokens with SHA-256 session hash storage, and session create/authenticate/revoke/revoke-all with audit events. `roles.ts` adds email validation/conflict handling.
- `apps/api/src/routes/auth.ts` implements public `POST /api/v1/auth/login` (`idempotency: 'not-required'`, `auth` rate bucket keyed by peer IP) and session-only `POST /api/v1/auth/logout` (`authorization: 'authenticated'`, agent credentials `403`, user-session revocation). `apps/api/src/auth.ts` dispatches by token prefix, resolves user session permissions via `resolveEffectivePermissionSet({ kind: 'user', userId })`, and preserves `401`/`403`/header-conflict/dev-fallback behavior.
- `packages/wiki` accepts `WikiActor`/`WikiActorInput`; HTTP user-session writes record `author_type: 'human'`/`author_id: userId` and audit `actorType: 'user'`, while agent/default behavior is unchanged.
- Worker CLI keeps `user:create --tenant --name`; adds optional `--email` + `--password-stdin` together and `user:set-password --tenant --user-id --password-stdin` (stdin only, no TTY, one trailing newline stripped), revoking active sessions on password change; root/worker scripts updated.
- Tests: `tests/unit/user-auth.test.ts` (token shape/parsing, scrypt hashing/verification, normalization/validation, contract modes, login validation/uniform 401/auth-bucket coverage) and `tests/integration/user-auth.test.ts` (lifecycle/audit/RLS, HTTP login/logout/uniform failures/no replay storage/agent 403, IP-keyed rate limit, role changes mid-session, human attribution, cross-tenant isolation, CLI stdin, expiry/revocation/password-change invalidation). Existing auth/roles/MCP/contract/wiki/rate-limit/tenant-isolation suites still pass.

## Validation / follow-up

- Apply migration `0016` locally and verify architecture/RLS conformance (all new tables tenant-scoped, forced RLS, tenant-only policy, composite tenant FKs). Done; see STORY-0009 and `.ai/STATE.md` for exact validation totals.
- Implemented follow-up (STORY-0011): `listUserSessions` and CLI `identity:user:session:list`/`identity:user:session:revoke` expose tenant-scoped session metadata without token hashes and let operators revoke all active sessions for a user (idempotent, audited as `user.sessions_revoked` only when rows change; no password change, no authorization-epoch bump). HTTP logout and password-change revocation semantics are unchanged.
- Deferred follow-ups remain: OIDC/SSO, password reset/MFA, browser cookies/CSRF/UI, role/credential admin HTTP API/UI, MCP user auth, per-resource ACLs, permission caching, removing the gated dev fallback. Agent credential rotation CLI was added separately under ADR 0002 in STORY-0013.
