/**
 * Local provisioning CLI for agent bearer credentials (ADR 0002).
 *
 * Usage (worker-role environment required by loadConfig):
 *   pnpm identity:issue -- --tenant <uuid> --agent-name <name> --label <label> --scope <scopes> [--expires-at <iso>]
 *   pnpm identity:issue -- --tenant <uuid> --agent-id <uuid> --label <label> --scope <scopes> [--expires-at <iso>]
 *   pnpm identity:revoke -- --tenant <uuid> --credential <uuid>
 *
 * `--scope` is a comma-separated list of endpoint actions (`wiki.page.read`),
 * namespace wildcards (`wiki.*`), or `*`. Scopes are required and stored with
 * the credential's hash.
 *
 * The plaintext token is printed once on stdout by `issue`; only its hash is
 * stored. This CLI uses the RLS-respecting DATABASE_URL inside `withTenant`, so
 * it needs no RLS bypass even though it loads role 'worker' to reuse the
 * worker/migrate environment contract.
 */

import pg from 'pg';
import { ConfigError, loadConfig, withTenant } from '@wikern/shared';
import { createAgent, issueCredential, revokeCredential } from '@wikern/identity';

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

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command !== 'issue' && command !== 'revoke') {
    throw new Error('command must be "issue" or "revoke"');
  }
  const flags = parseFlags(rest);

  const config = loadConfig('worker');
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 1 });

  try {
    if (command === 'issue') {
      rejectUnknown(flags, ['tenant', 'agent-name', 'agent-id', 'label', 'scope', 'expires-at']);
      const tenantId = required(flags, 'tenant');
      const label = required(flags, 'label');
      const scopes = required(flags, 'scope')
        .split(',')
        .map((scope) => scope.trim())
        .filter((scope) => scope.length > 0);
      if (scopes.length === 0) throw new Error('--scope must name at least one action or wildcard');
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
