# ADR 0003 — Users, roles, and effective permission sets for action authorization

- **Status:** Accepted (implemented in STORY-0008; HTTP user login/sessions added by ADR 0004/STORY-0009; local CLI lifecycle completed by STORY-0010; identity inspection/session admin CLI added by STORY-0011; role assignment listing added by STORY-0012; guarded role deletion CLI added by STORY-0014)
- **Date:** 2026-12-29
- **Deciders:** Repository maintainer(s) (approved 2026-12-29 via "proceed" with the five recommended defaults)
- **Related:** ADR 0002 (stages 1–3 implemented), `packages/identity`, `packages/shared/src/repository.ts`, `apps/api/src/auth.ts`, `apps/mcp/src/auth.ts`, `apps/worker/src/identity-cli.ts`, `docs/runbooks/permission-service-fails.md`, `docs/runbooks/permission-change-mid-flight.md`, `docs/stories/STORY-0008-users-roles-effective-permissions.md`

## Context

Today both request surfaces authenticate agent bearer credentials and authorize each action against the credential's `scopes` array (`*`, exact action, or `prefix.*`). `@wikern/identity` owns `agent` and `agent_credential` (migrations 0013/0014); there are no `app_user`, role, assignment, or authorization-epoch tables. The HTTP contract preHandler and the MCP per-call authorizer both call `allowsAction(scopes, action)`.

Remaining gaps recorded in README/PRD/ADR 0002/ARCHITECTURE and the permission runbooks:

- No user principal or role hierarchy; a credential granted `*` can call every action in its tenant.
- No effective permission-set administration or version/epoch to fence stale projections (runbooks NFR-41 / AD-24).
- Authorization must fail **closed** (NFR-39) and must not leak resource existence (FR-212).
- `migrations/0002_tenant_baseline.sql` deliberately forbids page-level/classification predicates in RLS; those belong in the Permission Service (AD-4).
- `packages/shared/src/repository.ts` marks the future widening to an effective permission set, but currently `UnitOfWork` carries only `tenantId`.
- Dev fallbacks (`ALLOW_HEADER_TENANT` HTTP header / MCP `--tenant`) remain local-only and bypass credential scope checks; production refuses them.

Implementing a full user session/identity-provider stack and per-resource ACLs in one step would mix unrelated security surfaces. This ADR scopes the role/effective-permission model first and keeps existing agent credential behavior working.

## Proposed decision

Adopt a tenant-scoped role and effective permission-set model owned by `@wikern/identity`, introduced in one forward migration (`0015`) and rolled out behind the existing authorization enforcement points.

### 1. Data model (tenant-scoped, forced RLS)

All tables carry `tenant_id` with `ENABLE` + `FORCE ROW LEVEL SECURITY` and the standard `tenant_isolation` policy matching migrations 0002/0013/0014.

- `app_user` — `id`, `tenant_id`, `name`/`email` (non-secret profile fields), `created_at`. Admin-provisioned identity; authentication/login is out of scope for the first slice.
- `role` — `id`, `tenant_id`, `name` (unique per tenant), `created_at`.
- `role_scope` — `tenant_id`, `role_id`, `scope` (validated with the same scope grammar as credential scopes: `*`, exact action, or `prefix.*`). Unique `(role_id, scope)`.
- `agent_role` and `user_role` — explicit assignments `(tenant_id, principal_id, role_id, assigned_at, assigned_by)` with foreign keys to the owning agent/user and role, and `ON DELETE CASCADE` to the tenant/principal. Separate join tables keep real foreign keys (no polymorphic ids).
- `authorization_epoch` — one row per tenant (`tenant_id` primary key, `epoch bigint NOT NULL DEFAULT 0`, `updated_at`). Every mutation of roles, role scopes, assignments, credential scopes, or credential revocation that affects effective permissions bumps the epoch **in the same transaction** as the change. Identity creates the row lazily (`INSERT ... ON CONFLICT DO NOTHING`) before bumping so it does not depend on another package writing it.

No built-in/superuser role is seeded; a tenant without role assignments remains fail-closed for role-based access. Role names such as `reader`/`editor`/`admin` are operator conventions created through the CLI.

### 2. Effective permission resolution

Add an `EffectivePermissionSet` result in `@wikern/identity` carrying the principal, resolved scope decision, and `authorizationEpoch`. Authorization evaluates an action with a `allows(action)` predicate rather than flattening wildcard sets into a losing intersection:

- **Agent with no role assignments:** credential scopes alone (backward-compatible with ADR 0002 stage 2/3).
- **Agent with ≥1 role assignment:** action is allowed only when the union of assigned role scopes allows it **and** the credential scopes allow it. Credential scopes therefore cap a role grant (a read-only credential cannot exercise a write role); an empty/grant-empty role fails closed.
- **User principal:** union of assigned role scopes (when user authentication lands; user resolution can be unit/integration tested via the identity seam first).

Resolution happens inside the request/call tenant transaction and fails closed on lookup error; it does not fall back to cached or default-allow decisions. Each MCP tool call and each HTTP request resolves the current permission set, so role/credential changes apply immediately (well within the runbook's 60-second propagation intent). `authorizationEpoch` is returned with the decision so future cached/projected data can carry and compare it; this slice does not materialize permission caches.

The existing enforcement points remain the single gate: HTTP contract preHandler (`apps/api/src/auth.ts`) and MCP per-call authorizer (`apps/mcp/src/auth.ts`) consume the effective permission set instead of raw credential scopes. `UnitOfWork`/`withScope` is **not** widened in this slice; per-resource filtering seams remain deferred with per-resource ACLs.

### 3. Provisioning and administration

Extend the worker-environment CLI (`apps/worker/src/identity-cli.ts`, RLS-respecting `DATABASE_URL` inside `withTenant`) with explicit local/admin commands:

- `identity:role:create --tenant <uuid> --name <name> --scope <scopes>`
- `identity:role:assign --tenant <uuid> --role <role-id> --agent-id <uuid> | --user-id <uuid>`
- `identity:user:create --tenant <uuid> --name <name>`
- keep `identity:issue` / `identity:revoke`; credential issuance without a role still works as today.

Every mutation writes an audit event in the same transaction and returns structured JSON. No unauthenticated bootstrap endpoint is added.

### 4. Failure, error, and fallback behavior

- Permission resolution/lookup failure denies the action (fail closed) and maps to the standard error shape without revealing resource existence (NFR-39, FR-212); it never falls back to cached decisions or default-allow.
- Denied authenticated principals keep the existing `403 forbidden` standard shape; invalid/expired/revoked credentials keep `401 unauthenticated` / MCP `unauthenticated`.
- The gated dev fallback (`ALLOW_HEADER_TENANT=true`, HTTP tenant header / MCP `--tenant`) retains its local bypass semantics for now and remains refused in production; removing it remains a follow-up after all clients/tests migrate.

### 5. Deferred stages (explicit non-goals)

- User login/session/password/SSO/OAuth flows, browser sessions, and user self-service — require a separate decision/story.
- Per-resource ACLs, spaces/collections, classification/confidentiality filters, and RLS predicate changes — require a separate ADR/story; RLS stays tenant-only.
- Permission caching/materialized projections, role hierarchy inheritance, and role administration API/UI.
- Credential rotation/admin API and removing the dev fallback.

## Consequences

### Positive

- Users and agents get a real action-level role model with an auditable, versioned effective permission set; wildcard credentials alone no longer define the whole authorization policy.
- Backward compatible: existing agents/credentials without role assignments keep working unchanged.
- Immediate revocation/role-change propagation without a cache, and an epoch ready for future projection fencing.
- Reuses existing RLS, tenant transaction, error-shape, and CLI conventions; no RLS weakening or cross-package writes.

### Negative / risks

- Two transactions/extra queries per request to resolve roles + epoch; acceptable at current scale, caching can be added later with epoch fencing.
- The agent "no roles = credential scopes; with roles = intersection" rule has a transitional edge; documented and covered by tests.
- At STORY-0008 time, admin CLI created users/roles before a user login path existed; HTTP local password login/sessions were added by ADR 0004/STORY-0009 (OIDC/SSO, password reset/MFA, and browser UI remain deferred).
- Runbooks `permission-service-fails` / `permission-change-mid-flight` remain partially forward-looking (no separate service, no alerting) and must keep honest reachability labels.

### Neutral

- Roles are tenant-scoped action grants only; resource-level authorization remains tenant-wide until a later ACL stage.
- No built-in roles are seeded, so operators must provision roles deliberately.

## Alternatives considered

- **Keep credential scopes only for everyone:** rejected — does not model users/roles, effective permission sets, or revocation epochs required by the PRD/runbooks.
- **Effective scopes = credential scopes ∪ role scopes (additive):** rejected for agents because a narrowed read-only credential could still exercise write scopes granted by a role; intersection preserves least privilege.
- **Flatten wildcard sets to a concrete action list:** rejected — intersection of wildcard patterns does not compose cleanly; evaluate the two grants with `allowsAction` at decision time.
- **Widen `UnitOfWork`/`withScope` to require the effective permission set now:** deferred — large cross-package signature ripple with no per-resource filtering yet; keep authorization at surfaces for this slice.
- **Add user sessions/passwords/OIDC in this story:** rejected — separate security surface and decision; admin-provisioned users suffice to build the model and resolution seam now.
- **Put ACL predicates in RLS:** rejected by AD-5/0002 baseline — would duplicate the permission model into database policies.

## Approval questions (recommended defaults)

1. **Agent effective semantics:** roles ∩ credential scopes when role assignments exist; credential scopes alone when none (recommended). Alternative: additive union.
2. **Users in first slice:** admin-provisioned `app_user` + role assignments only; login/sessions/OIDC in a separate ADR/story (recommended).
3. **Built-in roles:** none seeded; roles created by CLI (recommended). Alternative: seed `reader`/`editor`/`admin`.
4. **Epoch granularity:** one monotonic tenant `authorization_epoch` bumped in the same transaction on permission mutations (recommended); per-principal epoch later if needed.
5. **Scope of ACLs:** action-level permissions for the tenant only; per-resource ACLs/spaces/collections deferred (recommended).

## Approval record

- 2026-12-29: maintainer approved ADR 0003 with "proceed" and the five recommended defaults: (1) agents with role assignments use role-union ∩ credential scopes, agents without roles keep credential scopes alone; (2) admin-provisioned `app_user` + role assignments only, login/sessions/OIDC deferred; (3) no built-in roles seeded, roles created via CLI; (4) one monotonic tenant `authorization_epoch` bumped transactionally on permission mutations; (5) action-level tenant permissions only, per-resource ACLs/spaces/collections deferred.

## Implemented evidence (STORY-0008)

- `migrations/0015_roles_effective_permissions.sql` adds `app_user`, `role`, `role_scope`, `agent_role`, `user_role`, and `authorization_epoch` with forced tenant RLS and composite tenant FKs (plus `(tenant_id, id)` uniqueness on `agent`); applied locally as migration 15/15.
- `@wikern/identity` adds `createRole`/`listRoles`/`setRoleScopes`, `createUser`/`listUsers`, `assignRoleToAgent`/`assignRoleToUser`, `getAuthorizationEpoch`/`bumpAuthorizationEpoch`, and `resolveEffectivePermissionSet` plus pure `evaluateAgentPermission`/`evaluateUserPermission`; role/scope/assignment/credential mutations bump the epoch and audit in the same transaction, while idempotent re-assignments do not bump/audit again.
- Resolution verifies the agent/user exists in the tenant and reads current role/scope rows per request/tool call with no cache; `credentialId`/`credentialScopes` come from the authenticated credential. HTTP `apps/api/src/auth.ts` and MCP `apps/mcp/src/auth.ts` keep `403 forbidden`/MCP `forbidden` and `401`/`unauthenticated` behavior; dev fallback semantics and production refusal are unchanged.
- Worker CLI adds `role:create`, `role:assign` (exactly one of `--agent-id`/`--user-id`), and `user:create` with matching root/worker scripts; existing `issue`/`revoke` remain.
- Validation: `pnpm verify` passed; Compose-network `tests/integration/roles.test.ts`, `tests/integration/mcp-auth.test.ts`, `tests/integration/auth.test.ts`, and related suites passed; see STORY-0008 and `.ai/STATE.md` for exact counts.

## Validation / follow-up

- Implemented follow-up: HTTP user password authentication and opaque sessions in ADR 0004/STORY-0009 consume the user role-union effective permission set and attribute wiki writes as `human`.
- Implemented follow-up: STORY-0010 adds `removeRoleFromAgent`/`removeRoleFromUser` (idempotent removal, epoch bump/audit only when a row is deleted), returns normalized scopes from `setRoleScopes`, and completes the local worker CLI with `role:set-scopes`, `role:unassign`, `role:list`, and `user:list`. STORY-0011 adds CLI listing for agents/credentials/sessions and admin user-session revocation; STORY-0012 adds read-only `listRoleAssignments`/CLI `role:assignment:list` for agent/user assignments with role names; STORY-0014 adds guarded `deleteRole`/CLI `role:delete` (refuses roles with remaining agent/user assignments, idempotent for absent/cross-tenant roles, epoch bump + `role.deleted` audit on actual deletion). This remains CLI-only; the admin API/UI is still deferred.
- Deferred to separate decisions/stories: OIDC/SSO, password reset/MFA, self-registration, browser cookie/CSRF UI, MCP user sessions, per-resource ACLs/spaces/collections, role hierarchy inheritance, role admin API/UI, permission caching/materialized projections, `UnitOfWork` permission widening, credential management HTTP API/UI, removing the gated dev fallback.
- Runbooks `permission-service-fails` and `permission-change-mid-flight` remain labeled not reachable because no separate Permission Service, projection fencing/metrics/alerting, or in-flight delivery re-check exists; their partial in-process behavior is noted there.
