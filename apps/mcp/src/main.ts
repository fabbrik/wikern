/**
 * apps/mcp — stdio MCP surface over the Wikern wiki loop.
 *
 * Usage:
 *   WIKERN_AGENT_TOKEN=<token> node apps/mcp/src/main.ts
 *   ALLOW_HEADER_TENANT=true node apps/mcp/src/main.ts --tenant <uuid> [--agent-id <uuid>]
 *
 * Configuration (DATABASE_URL, VALKEY_URL, object storage, WIKERN_AGENT_TOKEN)
 * comes from the environment via the single config module, exactly like the
 * API. The process loads role 'mcp', so WORKER_DATABASE_URL is refused, and it
 * asserts that its database credential cannot bypass RLS before serving any
 * call.
 *
 * Authentication reuses tenant-bound agent credentials (ADR 0002): the token's
 * tenant prefix opens the RLS transaction for lookup and the credential supplies
 * tenant, agent identity and scopes. The `--tenant` flag is a gated local
 * development/test stand-in accepted only with ALLOW_HEADER_TENANT=true; it is
 * refused in production.
 */

import pg from 'pg';
import { assertCannotBypassRls, ConfigError, loadConfig, RlsAssertionError } from '@wikern/shared';
import {
  McpAuthStartupError,
  createAuthorizedOperations,
  createToolAuthorizer,
  resolveMcpAuth,
  type McpAuth,
} from './auth.ts';
import { createSqlOperations } from './operations.ts';
import { createMcpServer, runStdioServer } from './protocol.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface CliOptions {
  readonly tenantId: string | undefined;
  readonly agentId: string | undefined;
}

function usage(): string {
  return (
    'Usage: WIKERN_AGENT_TOKEN=<token> node apps/mcp/src/main.ts\n' +
    '   or: ALLOW_HEADER_TENANT=true node apps/mcp/src/main.ts --tenant <uuid> [--agent-id <uuid>]'
  );
}

function parseArgs(argv: readonly string[]): CliOptions {
  let tenantId: string | undefined;
  let agentId: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--tenant' || arg === '--agent-id') {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} requires a value\n${usage()}`);
      if (arg === '--tenant') tenantId = value;
      else agentId = value;
      i += 1;
    } else if (arg.startsWith('--tenant=')) {
      tenantId = arg.slice('--tenant='.length);
    } else if (arg.startsWith('--agent-id=')) {
      agentId = arg.slice('--agent-id='.length);
    } else if (arg === '--help' || arg === '-h') {
      throw new Error(usage());
    } else {
      throw new Error(`unknown argument: ${arg}\n${usage()}`);
    }
  }

  if (tenantId !== undefined && !UUID_RE.test(tenantId)) {
    throw new Error(`--tenant must be a well-formed UUID\n${usage()}`);
  }
  if (agentId !== undefined && !UUID_RE.test(agentId)) {
    throw new Error(`--agent-id must be a well-formed UUID\n${usage()}`);
  }
  return { tenantId, agentId };
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
    return;
  }

  let config;
  try {
    config = loadConfig('mcp');
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
      return;
    }
    throw error;
  }

  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
  try {
    const client = await pool.connect();
    try {
      await assertCannotBypassRls(client);
    } finally {
      client.release();
    }
  } catch (error) {
    if (error instanceof RlsAssertionError) {
      console.error(error.message);
      await pool.end().catch(() => undefined);
      process.exit(1);
    }
    throw error;
  }

  let auth: McpAuth;
  try {
    auth = await resolveMcpAuth({
      pool,
      agentToken: config.agentToken,
      allowHeaderTenant: config.allowHeaderTenant,
      tenantId: options.tenantId,
      agentId: options.agentId,
    });
  } catch (error) {
    if (error instanceof McpAuthStartupError) {
      console.error(error.message);
      await pool.end().catch(() => undefined);
      process.exit(1);
    }
    throw error;
  }

  const agentId = auth.agentId;
  const baseOperations = createSqlOperations(pool, auth.tenantId, {
    ...(agentId !== undefined ? { agentId } : {}),
  });
  const operations = createAuthorizedOperations(
    baseOperations,
    createToolAuthorizer(pool, auth),
  );
  const server = createMcpServer({
    operations,
    instructions:
      'Wikern is a persistent, source-backed wiki. Preserve raw sources with ingest_source, ' +
      'apply them to wiki pages with update_wiki, and answer with query_wiki citations. ' +
      'Save reusable findings with save_discovery.',
  });

  const shutdown = async (): Promise<void> => {
    await pool.end().catch(() => undefined);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  // Only diagnostics on stderr — stdout is the JSON-RPC channel. Never log the token.
  console.error(
    JSON.stringify({ msg: 'wikern mcp server ready', role: config.role, authMode: auth.mode }),
  );
  await runStdioServer(process.stdin, process.stdout, server);
  await shutdown();
}

await main();
