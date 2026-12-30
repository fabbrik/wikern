/**
 * apps/mcp — stdio MCP surface over the Wikern wiki loop.
 *
 * Usage:
 *   node apps/mcp/src/main.ts --tenant <uuid> [--agent-id <uuid>]
 *
 * Configuration (DATABASE_URL, VALKEY_URL, object storage) comes from the
 * environment via the single config module, exactly like the API. The process
 * loads role 'mcp', so WORKER_DATABASE_URL is refused, and it asserts that its
 * database credential cannot bypass RLS before serving any call.
 *
 * The tenant is supplied as an argument because authentication does not exist
 * yet. That is a development stand-in, not an authorization model; do not expose
 * this server to untrusted callers.
 */

import pg from 'pg';
import { assertCannotBypassRls, ConfigError, loadConfig, RlsAssertionError } from '@wikern/shared';
import { createSqlOperations } from './operations.ts';
import { createMcpServer, runStdioServer } from './protocol.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface CliOptions {
  readonly tenantId: string;
  readonly agentId: string | undefined;
}

function usage(): string {
  return 'Usage: node apps/mcp/src/main.ts --tenant <uuid> [--agent-id <uuid>]';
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

  if (tenantId === undefined || !UUID_RE.test(tenantId)) {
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

  const operations = createSqlOperations(pool, options.tenantId, {
    ...(options.agentId !== undefined ? { agentId: options.agentId } : {}),
  });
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

  // Only diagnostics on stderr — stdout is the JSON-RPC channel.
  console.error(JSON.stringify({ msg: 'wikern mcp server ready', role: config.role }));
  await runStdioServer(process.stdin, process.stdout, server);
  await shutdown();
}

await main();
