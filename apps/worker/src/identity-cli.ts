/**
 * Local provisioning CLI for agent credentials, users, roles, role
 * assignments, and user passwords (ADR 0002 / ADR 0003 / ADR 0004).
 *
 * Usage (worker-role environment required by loadConfig):
 *   pnpm identity:issue -- --tenant <uuid> --agent-name <name> --label <label> --scope <scopes> [--expires-at <iso>]
 *   pnpm identity:issue -- --tenant <uuid> --agent-id <uuid> --label <label> --scope <scopes> [--expires-at <iso>]
 *   pnpm identity:revoke -- --tenant <uuid> --credential <uuid>
 *   pnpm identity:credential:rotate -- --tenant <uuid> --credential <uuid> --label <label> --scope <scopes> [--expires-at <iso>]
 *   pnpm identity:agent:list -- --tenant <uuid>
 *   pnpm identity:credential:list -- --tenant <uuid>
 *   pnpm identity:role:create -- --tenant <uuid> --name <name> --scope <scopes>
 *   pnpm identity:role:assign -- --tenant <uuid> --role <role-id> --agent-id <uuid> | --user-id <uuid>
 *   pnpm identity:role:set-scopes -- --tenant <uuid> --role <role-id> --scope <scopes>
 *   pnpm identity:role:unassign -- --tenant <uuid> --role <role-id> --agent-id <uuid> | --user-id <uuid>
 *   pnpm identity:role:list -- --tenant <uuid>
 *   pnpm identity:role:delete -- --tenant <uuid> --role <role-id>
 *   pnpm identity:role:assignment:list -- --tenant <uuid>
 *   pnpm identity:user:create -- --tenant <uuid> --name <name> [--email <address> --password-stdin]
 *   pnpm identity:user:set-password -- --tenant <uuid> --user-id <uuid> --password-stdin
 *   pnpm identity:user:list -- --tenant <uuid>
 *   pnpm identity:user:session:list -- --tenant <uuid> --user-id <uuid>
 *   pnpm identity:user:session:revoke -- --tenant <uuid> --user-id <uuid>
 *
 * `--scope` is a comma-separated list of endpoint actions (`wiki.page.read`),
 * namespace wildcards (`wiki.*`), or `*`. Scopes are required and stored with
 * the credential's hash / as role grants.
 *
 * `--password-stdin` reads the password from standard input on a single line
 * (a trailing newline is stripped). Passwords are never accepted in argv or
 * environment variables and are never printed. `--email` and `--password-stdin`
 * must be supplied together on `user:create` to provision a login-capable user.
 *
 * The plaintext token is printed once on stdout by `issue`; only its hash is
 * stored. This CLI uses the RLS-respecting DATABASE_URL inside `withTenant`, so
 * it needs no RLS bypass even though it loads role 'worker' to reuse the
 * worker/migrate environment contract.
 */

import pg from 'pg';
import { ConfigError, loadConfig, withTenant } from '@wikern/shared';
import {
  assignRoleToAgent,
  assignRoleToUser,
  createAgent,
  createRole,
  createUser,
  deleteRole,
  getAuthorizationEpoch,
  issueCredential,
  listAgents,
  listCredentials,
  listRoleAssignments,
  listRoles,
  listUserSessions,
  listUsers,
  removeRoleFromAgent,
  removeRoleFromUser,
  revokeCredential,
  revokeUserSessions,
  rotateCredential,
  setRoleScopes,
  setUserPassword,
} from '@wikern/identity';

/** Flags that carry no value and act as booleans when present. */
const BOOLEAN_FLAGS = new Set(['password-stdin']);

function parseFlags(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined || !arg.startsWith('--')) {
      throw new Error(`unexpected argument: ${arg ?? ''}`);
    }
    const key = arg.slice(2);
    if (BOOLEAN_FLAGS.has(key)) {
      if (flags.has(key)) throw new Error(`duplicate flag: --${key}`);
      flags.set(key, 'true');
      continue;
    }
    const value = argv[i + 1];
    if (key.length === 0 || value === undefined || value.startsWith('--')) {
      throw new Error(`missing value for --${key}`);
    }
    if (flags.has(key)) throw new Error(`duplicate flag: --${key}`);
    flags.set(key, value);
    i += 1;
  }
  return flags;
}

async function readPasswordFromStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    throw new Error('--password-stdin requires the password to be piped on standard input');
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw.endsWith('\r\n') ? raw.slice(0, -2) : raw.endsWith('\n') ? raw.slice(0, -1) : raw;
}

function rejectUnknown(flags: Map<string, string>, allowed: readonly string[]): void {
  for (const key of flags.keys()) {
    if (!allowed.includes(key)) throw new Error(`unknown flag: --${key}`);
  }
}

function required(flags: Map<string, string>, key: string): string {
  const value = flags.get(key);
  if (value === undefined || value.trim() === '') throw new Error(`--${key} is required`);
  return value;
}

function parseScopeFlag(flags: Map<string, string>): string[] {
  const scopes = required(flags, 'scope')
    .split(',')
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  if (scopes.length === 0) throw new Error('--scope must name at least one action or wildcard');
  return scopes;
}

const COMMANDS = new Set([
  'issue',
  'revoke',
  'credential:rotate',
  'agent:list',
  'credential:list',
  'role:create',
  'role:assign',
  'role:set-scopes',
  'role:unassign',
  'role:list',
  'role:delete',
  'role:assignment:list',
  'user:create',
  'user:set-password',
  'user:list',
  'user:session:list',
  'user:session:revoke',
]);

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === undefined || !COMMANDS.has(command)) {
    throw new Error(
      'command must be one of "issue", "revoke", "credential:rotate", "agent:list", "credential:list", "role:create", "role:assign", "role:set-scopes", "role:unassign", "role:list", "role:delete", "role:assignment:list", "user:create", "user:set-password", "user:list", "user:session:list", or "user:session:revoke"',
    );
  }
  const flags = parseFlags(rest);

  const config = loadConfig('worker');
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 1 });

  try {
    if (command === 'issue') {
      rejectUnknown(flags, ['tenant', 'agent-name', 'agent-id', 'label', 'scope', 'expires-at']);
      const tenantId = required(flags, 'tenant');
      const label = required(flags, 'label');
      const scopes = parseScopeFlag(flags);
      const agentName = flags.get('agent-name');
      const agentId = flags.get('agent-id');
      if ((agentName === undefined) === (agentId === undefined)) {
        throw new Error('provide exactly one of --agent-name or --agent-id');
      }
      const expiresRaw = flags.get('expires-at');
      let expiresAt: Date | undefined;
      if (expiresRaw !== undefined) {
        expiresAt = new Date(expiresRaw);
        if (Number.isNaN(expiresAt.getTime())) throw new Error('--expires-at must be a valid ISO date');
      }

      const issued = await withTenant(pool, tenantId, async (uow) => {
        let resolvedAgentId: string;
        let createdAgent = false;
        if (agentId !== undefined) {
          resolvedAgentId = agentId;
        } else {
          const agent = await createAgent(uow, { name: agentName ?? '' });
          resolvedAgentId = agent.id;
          createdAgent = true;
        }
        const credential = await issueCredential(uow, {
          agentId: resolvedAgentId,
          label,
          scopes,
          ...(expiresAt !== undefined ? { expiresAt } : {}),
        });
        return { createdAgent, agentId: resolvedAgentId, credential };
      });

      console.log(
        JSON.stringify({
          tenantId,
          agentId: issued.agentId,
          createdAgent: issued.createdAgent,
          credentialId: issued.credential.credential.id,
          label: issued.credential.credential.label,
          scopes: issued.credential.credential.scopes,
          expiresAt: issued.credential.credential.expiresAt?.toISOString() ?? null,
          // Shown once; never stored in plaintext or logged by the API.
          token: issued.credential.token,
        }),
      );
      return;
    }

    if (command === 'agent:list') {
      rejectUnknown(flags, ['tenant']);
      const tenantId = required(flags, 'tenant');
      const agents = await withTenant(pool, tenantId, (uow) => listAgents(uow));
      console.log(
        JSON.stringify({
          tenantId,
          agents: agents.map((agent) => ({
            agentId: agent.id,
            name: agent.name,
            createdAt: agent.createdAt.toISOString(),
          })),
        }),
      );
      return;
    }

    if (command === 'credential:list') {
      rejectUnknown(flags, ['tenant']);
      const tenantId = required(flags, 'tenant');
      const credentials = await withTenant(pool, tenantId, (uow) => listCredentials(uow));
      console.log(
        JSON.stringify({
          tenantId,
          credentials: credentials.map((credential) => ({
            credentialId: credential.id,
            agentId: credential.agentId,
            label: credential.label,
            scopes: credential.scopes,
            expiresAt: credential.expiresAt?.toISOString() ?? null,
            revokedAt: credential.revokedAt?.toISOString() ?? null,
            createdAt: credential.createdAt.toISOString(),
          })),
        }),
      );
      return;
    }

    if (command === 'role:create') {
      rejectUnknown(flags, ['tenant', 'name', 'scope']);
      const tenantId = required(flags, 'tenant');
      const name = required(flags, 'name');
      const scopes = parseScopeFlag(flags);
      const result = await withTenant(pool, tenantId, async (uow) => {
        const role = await createRole(uow, { name, scopes });
        const authorizationEpoch = await getAuthorizationEpoch(uow);
        return { role, authorizationEpoch };
      });
      console.log(
        JSON.stringify({
          tenantId,
          roleId: result.role.id,
          name: result.role.name,
          scopes: result.role.scopes,
          authorizationEpoch: result.authorizationEpoch,
        }),
      );
      return;
    }

    if (command === 'role:assign') {
      rejectUnknown(flags, ['tenant', 'role', 'agent-id', 'user-id']);
      const tenantId = required(flags, 'tenant');
      const roleId = required(flags, 'role');
      const agentId = flags.get('agent-id');
      const userId = flags.get('user-id');
      if ((agentId === undefined) === (userId === undefined)) {
        throw new Error('provide exactly one of --agent-id or --user-id');
      }
      const result = await withTenant(pool, tenantId, async (uow) => {
        const assignment =
          agentId !== undefined
            ? await assignRoleToAgent(uow, { agentId, roleId })
            : await assignRoleToUser(uow, { userId: userId ?? '', roleId });
        const authorizationEpoch = await getAuthorizationEpoch(uow);
        return { assignment, authorizationEpoch };
      });
      console.log(
        JSON.stringify({
          tenantId,
          roleId: result.assignment.roleId,
          ...(agentId !== undefined ? { agentId } : { userId }),
          assignedAt: result.assignment.assignedAt.toISOString(),
          assignedBy: result.assignment.assignedBy,
          authorizationEpoch: result.authorizationEpoch,
        }),
      );
      return;
    }

    if (command === 'role:set-scopes') {
      rejectUnknown(flags, ['tenant', 'role', 'scope']);
      const tenantId = required(flags, 'tenant');
      const roleId = required(flags, 'role');
      const scopes = parseScopeFlag(flags);
      const result = await withTenant(pool, tenantId, async (uow) => {
        const normalizedScopes = await setRoleScopes(uow, roleId, scopes);
        const authorizationEpoch = await getAuthorizationEpoch(uow);
        return { scopes: normalizedScopes, authorizationEpoch };
      });
      console.log(
        JSON.stringify({
          tenantId,
          roleId,
          scopes: result.scopes,
          authorizationEpoch: result.authorizationEpoch,
        }),
      );
      return;
    }

    if (command === 'role:unassign') {
      rejectUnknown(flags, ['tenant', 'role', 'agent-id', 'user-id']);
      const tenantId = required(flags, 'tenant');
      const roleId = required(flags, 'role');
      const agentId = flags.get('agent-id');
      const userId = flags.get('user-id');
      if ((agentId === undefined) === (userId === undefined)) {
        throw new Error('provide exactly one of --agent-id or --user-id');
      }
      const result = await withTenant(pool, tenantId, async (uow) => {
        const removed =
          agentId !== undefined
            ? await removeRoleFromAgent(uow, { agentId, roleId })
            : await removeRoleFromUser(uow, { userId: userId ?? '', roleId });
        const authorizationEpoch = await getAuthorizationEpoch(uow);
        return { removed, authorizationEpoch };
      });
      console.log(
        JSON.stringify({
          tenantId,
          roleId,
          ...(agentId !== undefined ? { agentId } : { userId }),
          removed: result.removed,
          authorizationEpoch: result.authorizationEpoch,
        }),
      );
      return;
    }

    if (command === 'role:list') {
      rejectUnknown(flags, ['tenant']);
      const tenantId = required(flags, 'tenant');
      const result = await withTenant(pool, tenantId, async (uow) => ({
        roles: await listRoles(uow),
        authorizationEpoch: await getAuthorizationEpoch(uow),
      }));
      console.log(
        JSON.stringify({
          tenantId,
          authorizationEpoch: result.authorizationEpoch,
          roles: result.roles.map((role) => ({
            roleId: role.id,
            name: role.name,
            scopes: role.scopes,
            createdAt: role.createdAt.toISOString(),
          })),
        }),
      );
      return;
    }

    if (command === 'role:delete') {
      rejectUnknown(flags, ['tenant', 'role']);
      const tenantId = required(flags, 'tenant');
      const roleId = required(flags, 'role');
      const result = await withTenant(pool, tenantId, async (uow) => {
        const deleted = await deleteRole(uow, roleId);
        const authorizationEpoch = await getAuthorizationEpoch(uow);
        return { deleted, authorizationEpoch };
      });
      console.log(
        JSON.stringify({
          tenantId,
          roleId,
          deleted: result.deleted,
          authorizationEpoch: result.authorizationEpoch,
        }),
      );
      return;
    }

    if (command === 'role:assignment:list') {
      rejectUnknown(flags, ['tenant']);
      const tenantId = required(flags, 'tenant');
      const result = await withTenant(pool, tenantId, async (uow) => ({
        assignments: await listRoleAssignments(uow),
        authorizationEpoch: await getAuthorizationEpoch(uow),
      }));
      console.log(
        JSON.stringify({
          tenantId,
          authorizationEpoch: result.authorizationEpoch,
          assignments: result.assignments.map((assignment) => ({
            roleId: assignment.roleId,
            roleName: assignment.roleName,
            principalType: assignment.principalType,
            principalId: assignment.principalId,
            assignedAt: assignment.assignedAt.toISOString(),
            assignedBy: assignment.assignedBy,
          })),
        }),
      );
      return;
    }

    if (command === 'user:list') {
      rejectUnknown(flags, ['tenant']);
      const tenantId = required(flags, 'tenant');
      const result = await withTenant(pool, tenantId, async (uow) => ({
        users: await listUsers(uow),
        authorizationEpoch: await getAuthorizationEpoch(uow),
      }));
      console.log(
        JSON.stringify({
          tenantId,
          authorizationEpoch: result.authorizationEpoch,
          users: result.users.map((user) => ({
            userId: user.id,
            name: user.name,
            email: user.email,
            createdAt: user.createdAt.toISOString(),
          })),
        }),
      );
      return;
    }

    if (command === 'user:session:list') {
      rejectUnknown(flags, ['tenant', 'user-id']);
      const tenantId = required(flags, 'tenant');
      const userId = required(flags, 'user-id');
      const sessions = await withTenant(pool, tenantId, (uow) => listUserSessions(uow, userId));
      console.log(
        JSON.stringify({
          tenantId,
          userId,
          sessions: sessions.map((session) => ({
            sessionId: session.id,
            createdAt: session.createdAt.toISOString(),
            expiresAt: session.expiresAt.toISOString(),
            revokedAt: session.revokedAt?.toISOString() ?? null,
          })),
        }),
      );
      return;
    }

    if (command === 'user:session:revoke') {
      rejectUnknown(flags, ['tenant', 'user-id']);
      const tenantId = required(flags, 'tenant');
      const userId = required(flags, 'user-id');
      const revokedSessions = await withTenant(pool, tenantId, async (uow) => {
        // Validate user existence in the tenant before revoking; missing/other-tenant users fail closed.
        await listUserSessions(uow, userId);
        return revokeUserSessions(uow, userId);
      });
      console.log(JSON.stringify({ tenantId, userId, revokedSessions }));
      return;
    }

    if (command === 'user:create') {
      rejectUnknown(flags, ['tenant', 'name', 'email', 'password-stdin']);
      const tenantId = required(flags, 'tenant');
      const name = required(flags, 'name');
      const email = flags.get('email');
      const usePasswordStdin = flags.has('password-stdin');
      if ((email !== undefined) !== usePasswordStdin) {
        throw new Error('provide --email and --password-stdin together for a login-capable user');
      }
      const password = usePasswordStdin ? await readPasswordFromStdin() : undefined;
      const result = await withTenant(pool, tenantId, async (uow) => {
        const user = await createUser(uow, {
          name,
          ...(email !== undefined ? { email } : {}),
        });
        const passwordResult =
          password !== undefined ? await setUserPassword(uow, user.id, password) : undefined;
        return { user, passwordResult };
      });
      console.log(
        JSON.stringify({
          tenantId,
          userId: result.user.id,
          name: result.user.name,
          email: result.user.email,
          createdAt: result.user.createdAt.toISOString(),
          ...(result.passwordResult !== undefined ? { passwordSet: true } : {}),
        }),
      );
      return;
    }

    if (command === 'user:set-password') {
      rejectUnknown(flags, ['tenant', 'user-id', 'password-stdin']);
      const tenantId = required(flags, 'tenant');
      const userId = required(flags, 'user-id');
      if (!flags.has('password-stdin')) {
        throw new Error('--password-stdin is required');
      }
      const password = await readPasswordFromStdin();
      const updated = await withTenant(pool, tenantId, (uow) =>
        setUserPassword(uow, userId, password),
      );
      console.log(
        JSON.stringify({
          tenantId,
          userId: updated.userId,
          updatedAt: updated.updatedAt.toISOString(),
          revokedSessions: updated.revokedSessions,
        }),
      );
      return;
    }

    if (command === 'credential:rotate') {
      rejectUnknown(flags, ['tenant', 'credential', 'label', 'scope', 'expires-at']);
      const tenantId = required(flags, 'tenant');
      const credentialId = required(flags, 'credential');
      const label = required(flags, 'label');
      const scopes = parseScopeFlag(flags);
      const expiresRaw = flags.get('expires-at');
      let expiresAt: Date | undefined;
      if (expiresRaw !== undefined) {
        expiresAt = new Date(expiresRaw);
        if (Number.isNaN(expiresAt.getTime())) throw new Error('--expires-at must be a valid ISO date');
      }

      const result = await withTenant(pool, tenantId, async (uow) => {
        const rotated = await rotateCredential(uow, credentialId, {
          label,
          scopes,
          ...(expiresAt !== undefined ? { expiresAt } : {}),
        });
        const authorizationEpoch = await getAuthorizationEpoch(uow);
        return { rotated, authorizationEpoch };
      });
      console.log(
        JSON.stringify({
          tenantId,
          agentId: result.rotated.issued.credential.agentId,
          previousCredentialId: result.rotated.revoked.id,
          previousRevokedAt: result.rotated.revoked.revokedAt?.toISOString() ?? null,
          credentialId: result.rotated.issued.credential.id,
          label: result.rotated.issued.credential.label,
          scopes: result.rotated.issued.credential.scopes,
          expiresAt: result.rotated.issued.credential.expiresAt?.toISOString() ?? null,
          authorizationEpoch: result.authorizationEpoch,
          // Shown once; never stored in plaintext or logged by the API.
          token: result.rotated.issued.token,
        }),
      );
      return;
    }

    rejectUnknown(flags, ['tenant', 'credential']);
    const tenantId = required(flags, 'tenant');
    const credentialId = required(flags, 'credential');
    const credential = await withTenant(pool, tenantId, (uow) => revokeCredential(uow, credentialId));
    console.log(
      JSON.stringify({
        tenantId: credential.tenantId,
        agentId: credential.agentId,
        credentialId: credential.id,
        revokedAt: credential.revokedAt?.toISOString() ?? null,
      }),
    );
  } finally {
    await pool.end().catch(() => undefined);
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
  } else {
    console.error((error as Error).message);
  }
  process.exitCode = 1;
}
