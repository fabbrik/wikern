# Identity administration

[Documentation index](README.md) · [HTTP API](HTTP_API.md) · [MCP server](MCP.md)

Administration is currently a local CLI workflow. There is no identity administration HTTP API or browser UI. HTTP accepts agent credentials and user sessions; MCP accepts agent credentials only.

## Setup

Start the [development stack](../README.md#quick-start) and wait for migrations to complete. From the repository root, create a local tenant:

```sh
pnpm --filter @wikern/examples demo:seed
```

Copy the `tenantId` from the JSON output. The seed helper loads `.env` automatically. The root identity commands do **not** load `.env`; export its values in your administrative shell before issuing a credential:

```sh
set -a
. ./.env
set +a
pnpm identity:issue -- --tenant <tenant-uuid> --agent-name "local-agent" --label "dev" --scope "wiki.*"
```

Replace angle-bracket placeholders with actual values before running commands. Only source your own trusted `.env` file. The CLI requires the worker configuration, but its identity operations use the RLS-respecting `DATABASE_URL`. Use the MCP launcher to remove the worker credential from the MCP process.

The command returns JSON containing the new credential and plaintext token. Store the token securely; it is shown only at issuance or rotation. Export it as `WIKERN_AGENT_TOKEN` for MCP, or send it in the HTTP `Authorization: Bearer <token>` header. Do not commit it to client configuration or paste it into an issue.

## Permission rules

| Principal | Effective permissions |
|---|---|
| Agent with no roles | Credential scopes |
| Agent with roles | Role scope union intersected with credential scopes |
| User session | Role scope union |

Scopes accept exact actions, namespace wildcards such as `wiki.*`, and `*`. Authorization is tenant-wide and action-level; per-resource ACLs are not implemented. No roles are seeded. Removing an agent's last role restores its credential-only permissions, which can **increase** access if its credential has broad scopes.

The development-only `ALLOW_HEADER_TENANT` fallback bypasses permission checks. It is enabled in the Compose API and refused when `NODE_ENV=production`.

## Command examples

These are independent examples, **not a script to execute in order**. Replace every placeholder and choose only the operation you need. For password operations, supply a protected local file containing one password line (minimum 12 characters), or pipe from your password manager. Avoid literal passwords in shell history; delete temporary password files after use.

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
pnpm identity:user:create -- --tenant <tenant-uuid> --name "Bob" --email "bob@example.com" --password-stdin < /path/to/protected-password-file
pnpm identity:user:set-password -- --tenant <tenant-uuid> --user-id <user-uuid> --password-stdin < /path/to/protected-password-file
pnpm identity:user:list -- --tenant <tenant-uuid>
pnpm identity:user:session:list -- --tenant <tenant-uuid> --user-id <user-uuid>
pnpm identity:user:session:revoke -- --tenant <tenant-uuid> --user-id <user-uuid>
pnpm identity:revoke -- --tenant <tenant-uuid> --credential <credential-uuid>
```

## Lifecycle behavior

`identity:issue` prints the token once; only its SHA-256 digest is stored and scopes are stored on the credential.

`credential:rotate` atomically locks an unrevoked credential in the tenant, issues a replacement with the requested label/scopes/optional expiry, and revokes the previous credential in the same transaction; it prints the new token once (never the old token) and fails without issuing anything for unknown, cross-tenant, or already-revoked credentials. An expired but unrevoked credential can be rotated.

`role:create` requires at least one comma-separated scope; roles have no built-in seed, so operators create them explicitly. Assigning a role to an agent changes its effective permissions from credential-only to role-union ∩ credential-scopes; re-assigning an existing role is idempotent.

`role:set-scopes` atomically replaces a role's grants, and `role:unassign` removes one role assignment idempotently (repeating it returns `removed: false` without another epoch bump or audit entry); both changes apply on the next HTTP request or MCP tool call without reissuing tokens. Removing an agent's last role returns it to credential-scope-only behavior per ADR 0003.

`agent:list` and `credential:list` print tenant-scoped agents/credential metadata (including revoked/expired timestamps) without token secrets or hashes; `role:list` and `user:list` print tenant-scoped roles/users with the authorization epoch and without secrets; `role:delete` idempotently deletes an unassigned role (bumping the epoch and auditing `role.deleted`), refusing roles that still have agent or user assignments with assignment counts so operators unassign explicitly first; `role:assignment:list` prints all agent/user role assignments (including role names and timestamps) for audit.

`user:session:list` prints a user's session metadata (no token hashes), and `user:session:revoke` revokes all active sessions for that user without changing the password (idempotent, audited as `user.sessions_revoked` only when sessions were revoked).

`user:create` creates a tenant identity record; pass `--email` and `--password-stdin` together (passwords are read from stdin, minimum 12 characters, never argv/env/logs) to make the user login-capable. `user:set-password` rotates a password and revokes that user's active sessions. Existing email-less users and users without passwords cannot log in.

Pass an agent token or a login session token as `Authorization: Bearer <token>` (no tenant header needed) to call `/api/v1/wiki/...` or `/api/v1/organizations/...` within its effective permissions; pass an agent token as `WIKERN_AGENT_TOKEN` for the stdio MCP server (MCP does not accept user sessions).

## Limitations

User login uses admin-provisioned email/password identities and fixed 12-hour bearer sessions. There is no self-registration, OIDC/SSO, MFA, email verification, password reset flow, refresh token, or browser cookie session. Password changes revoke active sessions. Roles have no inheritance, permission cache, or per-resource filtering. See [ADR 0003](adr/0003-users-roles-effective-permissions.md) and [ADR 0004](adr/0004-user-authentication-sessions.md) for the decisions.
