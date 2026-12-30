/**
 * Shared plumbing for the two-framework MCP demo.
 *
 * These scripts are examples, not shipped framework adapters. Both frameworks
 * launch the same `apps/mcp` stdio server against the same tenant and database,
 * so every read and write they make crosses process and framework boundaries.
 *
 * No model provider is configured: the agents follow explicit, deterministic
 * steps over the real MCP tools. That keeps the demo runnable without API keys
 * while still exercising each framework's real MCP client integration.
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadConfig, newId, withTenant, type Config } from '@wikern/shared';

export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const MCP_ENTRY = join(REPO_ROOT, 'apps/mcp/src/main.ts');

/** Stable demo agent ids so page authorship is visible in the wiki. */
export const LANGGRAPH_AGENT_ID = '018f3a1c-0000-7000-8000-00000000a001';
export const ADK_AGENT_ID = '018f3a1c-0000-7000-8000-00000000a002';

export const RELEASE_NOTES_SLUG = 'release-train-notes';
export const INCIDENT_RUNBOOK_SLUG = 'checkout-incident-runbook';
export const DISCOVERY_SLUG = 'incident-followup';

export const INCIDENT_QUERY = 'checkout latency rollback';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RESULT_PREFIX = 'WIKERN_DEMO_RESULT=';

export function parseCliArgs(argv: readonly string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) continue;
    const eq = arg.indexOf('=');
    if (eq !== -1) {
      args[arg.slice(2, eq)] = arg.slice(eq + 1);
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      args[arg.slice(2)] = 'true';
      continue;
    }
    args[arg.slice(2)] = value;
    i += 1;
  }
  return args;
}

export function assertUuid(name: string, value: string | undefined): string {
  if (value === undefined || !UUID_RE.test(value)) {
    throw new Error(`--${name} must be a well-formed UUID`);
  }
  return value;
}

/**
 * Load the same public configuration the MCP server uses. The wrapper script
 * removes WORKER_DATABASE_URL first because AD-6 requires it to be absent from
 * every request-path process.
 */
export function loadDemoConfig(): Config {
  return loadConfig('mcp');
}

export function mcpServerEnv(config: Config): Record<string, string> {
  return {
    NODE_ENV: config.nodeEnv,
    LOG_LEVEL: config.logLevel,
    DATABASE_URL: config.databaseUrl,
    VALKEY_URL: config.valkeyUrl,
    OBJECT_STORAGE_ENDPOINT: config.objectStorage.endpoint,
    OBJECT_STORAGE_BUCKET: config.objectStorage.bucket,
    OBJECT_STORAGE_ACCESS_KEY_ID: config.objectStorage.accessKeyId,
    OBJECT_STORAGE_SECRET_ACCESS_KEY: config.objectStorage.secretAccessKey,
    PORT: String(config.port),
    // The local demo launches the MCP server with --tenant/--agent-id, which
    // requires the dev-only header-tenant flag (refused in production).
    ALLOW_HEADER_TENANT: 'true',
  };
}

export interface McpServerSpec {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Record<string, string>;
  readonly cwd: string;
}

export function mcpServerSpec(
  config: Config,
  tenantId: string,
  agentId: string,
): McpServerSpec {
  return {
    command: process.execPath,
    args: [MCP_ENTRY, '--tenant', tenantId, '--agent-id', agentId],
    env: mcpServerEnv(config),
    cwd: REPO_ROOT,
  };
}

/** Create a fresh demo tenant or reuse an existing one. */
export async function seedTenant(tenantId: string, name = 'Wikern cross-framework demo'): Promise<void> {
  const config = loadDemoConfig();
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 1 });
  try {
    await withTenant(pool, tenantId, async (uow) => {
      await uow.client.query(
        `INSERT INTO organizations (id, tenant_id, name) VALUES ($1, $1, $2) ON CONFLICT (id) DO NOTHING;`,
        [tenantId, name],
      );
    });
  } finally {
    await pool.end();
  }
}

export function newTenantId(): string {
  return newId();
}

/**
 * LangChain MCP tools return the text content block, which our server populates
 * with the JSON encoding of the tool result.
 */
export function parseTextJson<T>(value: unknown): T {
  if (typeof value !== 'string') {
    throw new Error(`expected a textual tool result, got ${typeof value}`);
  }
  return JSON.parse(value) as T;
}

interface McpContentResult {
  readonly content?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
  readonly isError?: boolean;
}

/**
 * ADK's McpTool returns the raw MCP CallToolResult, whose single text block is
 * the JSON encoding of the tool result.
 */
export function parseMcpResult<T>(value: unknown): T {
  if (typeof value !== 'object' || value === null) {
    throw new Error('expected an MCP CallToolResult object');
  }
  const result = value as McpContentResult;
  const text = result.content?.find((block) => block.type === 'text' && typeof block.text === 'string')?.text;
  if (text === undefined) {
    throw new Error('MCP tool result contained no text content');
  }
  if (result.isError === true) {
    throw new Error(`MCP tool returned an error: ${text}`);
  }
  return JSON.parse(text) as T;
}

/** Emit a machine-readable final line that the demo runner extracts. */
export function emitResult(value: unknown): void {
  console.log(`${RESULT_PREFIX}${JSON.stringify(value)}`);
}

export function extractResult(stdout: string): unknown {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith(RESULT_PREFIX));
  const line = lines.at(-1);
  if (line === undefined) {
    throw new Error(`agent produced no ${RESULT_PREFIX} line\nstdout:\n${stdout}`);
  }
  return JSON.parse(line.slice(RESULT_PREFIX.length)) as unknown;
}
