/**
 * Local provisioning CLI for agent credentials, users, roles, and role
 * assignments (ADR 0002 / ADR 0003).
 *
 * Usage (worker-role environment required by loadConfig):
 *   pnpm identity:issue -- --tenant <uuid> --agent-name <name> --label <label> --scope <scopes> [--expires-at <iso>]
 *   pnpm identity:issue -- --tenant <uuid> --agent-id <uuid> --label <label> --scope <scopes> [--expires-at <iso>]
 *   pnpm identity:revoke -- --tenant <uuid> --credential <uuid>
 *   pnpm identity:role:create -- --tenant <uuid> --name <name> --scope <scopes>
 *   pnpm identity:role:assign -- --tenant <uuid> --role <role-id> --agent-id <uuid> | --user-id <uuid>
 *   pnpm identity:user:create -- --tenant <uuid> --name <name>
 *
 * `--scope` is a comma-separated list of endpoint actions (`wiki.page.read`),
 * namespace wildcards (`wiki.*`), or `*`. Scopes are required and stored with
 * the credential's hash / as role grants.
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
  getAuthorizationEpoch,
  issueCredential,
  revokeCredential,
} from '@wikern/identity';

function parseFlags(argv: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined || !arg.startsWith('--')) {
      throw new Error(`unexpected argument: ${arg ?? ''}`);
    }
    const key = arg.slice(2);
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

const COMMANDS = new Set(['issue', 'revoke', 'role:create', 'role:assign', 'user:create']);

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === undefined || !COMMANDS.has(command)) {
    throw new Error(
      'command must be one of "issue", "revoke", "role:create", "role:assign", or "user:create"',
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

    if (command === 'user:create') {
      rejectUnknown(flags, ['tenant', 'name']);
      const tenantId = required(flags, 'tenant');
      const name = required(flags, 'name');
      const user = await withTenant(pool, tenantId, (uow) => createUser(uow, { name }));
      console.log(
        JSON.stringify({
          tenantId,
          userId: user.id,
          name: user.name,
          createdAt: user.createdAt.toISOString(),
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
