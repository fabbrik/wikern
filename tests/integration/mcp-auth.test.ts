/**
 * ADR 0002 / STORY-0007 — MCP credential authentication, per-tool scopes and
 * the gated dev `--tenant` stand-in through the real stdio server and Postgres.
 *
 * PREREQUISITE: the stack must be running and migrations applied (including 0013/0014).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import {
  assignRoleToAgent,
  createAgent,
  createRole,
  issueCredential,
  revokeCredential,
  setRoleScopes,
} from '../../packages/identity/src/index.ts';
import { withTenant } from '../../packages/shared/src/index.ts';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';
const REPO_ROOT = new URL('../../', import.meta.url).pathname;

const TENANT = '018f3a1c-0000-7000-8000-0000000017aa';

const baseEnv: Record<string, string> = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL: APP_URL,
  VALKEY_URL: 'redis://valkey:6379',
  OBJECT_STORAGE_ENDPOINT: 'http://minio:9000',
  OBJECT_STORAGE_BUCKET: 'wikern-attachments',
  OBJECT_STORAGE_ACCESS_KEY_ID: 'wikern_dev',
  OBJECT_STORAGE_SECRET_ACCESS_KEY: 'wikern_dev_only',
  PORT: '3001',
};

let pool: pg.Pool;
let worker: pg.Client;

async function cleanup(): Promise<void> {
  await worker.query('DELETE FROM outbox WHERE tenant_id = $1;', [TENANT]);
  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [TENANT]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [TENANT]);
}

interface Issued {
  agentId: string;
  credentialId: string;
  token: string;
}

async function issueFor(
  agentName: string,
  label: string,
  scopes: readonly string[],
  expiresAt?: Date,
): Promise<Issued> {
  return withTenant(pool, TENANT, async (uow) => {
    const agent = await createAgent(uow, { name: agentName });
    const issued = await issueCredential(uow, {
      agentId: agent.id,
      label,
      scopes,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    });
    return { agentId: agent.id, credentialId: issued.credential.id, token: issued.token };
  });
}

before(async () => {
  pool = new pg.Pool({ connectionString: APP_URL, max: 6 });
  worker = new pg.Client({ connectionString: WORKER_URL });
  await worker.connect();
  await cleanup();
  await worker.query(
    `INSERT INTO organizations (id, tenant_id, name) VALUES ($1, $1, 'MCP Auth');`,
    [TENANT],
  );
});

after(async () => {
  await cleanup();
  await pool.end();
  await worker.end();
});

interface JsonRpcMessage {
  readonly id?: string | number | null;
  readonly result?: Record<string, unknown>;
  readonly error?: { code: number; message: string };
}

interface SpawnOptions {
  readonly args?: readonly string[];
  readonly env?: Record<string, string>;
}

class McpClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, (message: JsonRpcMessage) => void>();
  private nextId = 1;
  readonly stderr: string[] = [];

  constructor(options: SpawnOptions = {}) {
    this.child = spawn(process.execPath, ['apps/mcp/src/main.ts', ...(options.args ?? [])], {
      cwd: REPO_ROOT,
      env: { ...baseEnv, ...(options.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child.stderr.on('data', (chunk: Buffer) => this.stderr.push(chunk.toString('utf8')));
    const lines = createInterface({ input: this.child.stdout });
    lines.on('line', (line) => {
      if (line.trim() === '') return;
      const message = JSON.parse(line) as JsonRpcMessage;
      if (typeof message.id === 'number') {
        const resolve = this.pending.get(message.id);
        if (resolve !== undefined) {
          this.pending.delete(message.id);
          resolve(message);
        }
      }
    });
  }

  request(method: string, params?: unknown): Promise<JsonRpcMessage> {
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}\n${this.stderr.join('')}`));
      }, 15_000);
      timer.unref();
      this.pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      const payload: Record<string, unknown> = { jsonrpc: '2.0', id, method };
      if (params !== undefined) payload['params'] = params;
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  async initialize(): Promise<void> {
    const response = await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'mcp-auth-test', version: '1.0.0' },
    });
    assert.ok(response.result, `initialize failed: ${JSON.stringify(response)}`);
  }

  async close(): Promise<void> {
    this.child.stdin.end();
    this.child.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        this.child.kill('SIGKILL');
        resolve();
      }, 2_000);
      timer.unref();
      this.child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

interface ToolCallResult {
  readonly isError: boolean;
  readonly text: string;
  readonly data?: Record<string, unknown>;
}

async function callTool(
  client: McpClient,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolCallResult> {
  const response = await client.request('tools/call', { name, arguments: args });
  assert.ok(response.result !== undefined, `tool call failed at protocol level: ${JSON.stringify(response)}`);
  const result = response.result as {
    content?: Array<{ type?: string; text?: string }>;
    isError?: boolean;
  };
  const text = result.content?.find((block) => block.type === 'text')?.text ?? '';
  if (result.isError === true) return { isError: true, text };
  return { isError: false, text, data: JSON.parse(text) as Record<string, unknown> };
}

interface SpawnExit {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runToExit(args: readonly string[], env: Record<string, string>): Promise<SpawnExit> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['apps/mcp/src/main.ts', ...args], {
      cwd: REPO_ROOT,
      env: { ...baseEnv, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`server did not exit in time\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, 15_000);
    timer.unref();
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

test('credential authenticates the MCP server, enforces per-tool scopes and attributes authorship', async () => {
  const credential = await issueFor('MCP Scoped Agent', 'mcp-scoped', [
    'wiki.source.ingest',
    'wiki.source.apply',
    'wiki.page.list',
    'wiki.page.read',
  ]);
  const client = new McpClient({ env: { WIKERN_AGENT_TOKEN: credential.token } });
  try {
    await client.initialize();

    const ingested = await callTool(client, 'ingest_source', {
      title: 'MCP Auth Notes',
      content: 'MCP tools require credential scopes and attribute pages to the agent.',
    });
    assert.equal(ingested.isError, false, ingested.text);
    const sourceId = (ingested.data?.['source'] as { id: string }).id;

    const applied = await callTool(client, 'update_wiki', { sourceId });
    assert.equal(applied.isError, false, applied.text);
    const page = applied.data?.['page'] as { slug: string; authorId: string; authorType: string };
    assert.equal(page.slug, 'mcp-auth-notes');
    assert.equal(page.authorId, credential.agentId, 'page authorship uses the credential agent id');
    assert.equal(page.authorType, 'agent');

    const listed = await callTool(client, 'list_pages', { limit: 10 });
    assert.equal(listed.isError, false, listed.text);
    assert.ok(
      (listed.data?.['pages'] as Array<{ slug: string }>).some((p) => p.slug === 'mcp-auth-notes'),
    );

    const deniedQuery = await callTool(client, 'query_wiki', { query: 'credential scopes' });
    assert.equal(deniedQuery.isError, true);
    assert.equal(deniedQuery.text, 'forbidden: credential is not allowed to perform wiki.query');

    const deniedSources = await callTool(client, 'list_sources', { limit: 10 });
    assert.equal(deniedSources.isError, true);
    assert.equal(deniedSources.text, 'forbidden: credential is not allowed to perform wiki.source.list');
  } finally {
    await client.close();
  }
});

test('wildcard scopes allow the namespace and mid-session revocation stops later calls', async () => {
  const credential = await issueFor('MCP Wildcard Agent', 'mcp-wildcard', ['wiki.*']);
  const client = new McpClient({ env: { WIKERN_AGENT_TOKEN: credential.token } });
  try {
    await client.initialize();

    const listed = await callTool(client, 'list_pages', { limit: 5 });
    assert.equal(listed.isError, false, listed.text);

    const queried = await callTool(client, 'query_wiki', { query: 'anything', limit: 1 });
    assert.equal(queried.isError, false, queried.text);

    await withTenant(pool, TENANT, (uow) => revokeCredential(uow, credential.credentialId));

    const denied = await callTool(client, 'list_pages', { limit: 5 });
    assert.equal(denied.isError, true);
    assert.equal(denied.text, 'unauthenticated: credential is invalid, expired, or revoked');
  } finally {
    await client.close();
  }
});

test('MCP role scope changes apply on the next tool call without restart', async () => {
  const credential = await issueFor('MCP Role Agent', 'mcp-role', ['wiki.*']);
  const role = await withTenant(pool, TENANT, async (uow) => {
    const created = await createRole(uow, { name: 'mcp-live-role', scopes: ['wiki.page.list'] });
    await assignRoleToAgent(uow, { agentId: credential.agentId, roleId: created.id });
    return created;
  });
  const client = new McpClient({ env: { WIKERN_AGENT_TOKEN: credential.token } });
  try {
    await client.initialize();

    const listed = await callTool(client, 'list_pages', { limit: 5 });
    assert.equal(listed.isError, false, listed.text);
    const deniedQuery = await callTool(client, 'query_wiki', { query: 'anything', limit: 1 });
    assert.equal(deniedQuery.isError, true);
    assert.match(deniedQuery.text, /^forbidden:/);

    await withTenant(pool, TENANT, (uow) =>
      setRoleScopes(uow, role.id, ['wiki.page.list', 'wiki.query']),
    );
    const allowedQuery = await callTool(client, 'query_wiki', { query: 'anything', limit: 1 });
    assert.equal(allowedQuery.isError, false, allowedQuery.text);

    await withTenant(pool, TENANT, (uow) => setRoleScopes(uow, role.id, ['wiki.page.list']));
    const deniedAgain = await callTool(client, 'query_wiki', { query: 'anything', limit: 1 });
    assert.equal(deniedAgain.isError, true);
    assert.match(deniedAgain.text, /^forbidden:/);
  } finally {
    await client.close();
  }
});

test('MCP role grants are capped by the credential scopes', async () => {
  const limited = await issueFor('MCP Limited Agent', 'mcp-limited', ['wiki.page.list']);
  await withTenant(pool, TENANT, async (uow) => {
    const role = await createRole(uow, { name: 'mcp-wildcard-role', scopes: ['wiki.*'] });
    await assignRoleToAgent(uow, { agentId: limited.agentId, roleId: role.id });
  });
  const client = new McpClient({ env: { WIKERN_AGENT_TOKEN: limited.token } });
  try {
    await client.initialize();
    const allowed = await callTool(client, 'list_pages', { limit: 5 });
    assert.equal(allowed.isError, false, allowed.text);
    const denied = await callTool(client, 'query_wiki', { query: 'anything', limit: 1 });
    assert.equal(denied.isError, true);
    assert.match(denied.text, /^forbidden:/);
  } finally {
    await client.close();
  }
});

test('missing, malformed, expired, revoked, or conflicting MCP auth refuses to start', async () => {
  const valid = await issueFor('MCP Startup Agent', 'mcp-startup', ['wiki.page.list']);

  const malformed = await runToExit([], { WIKERN_AGENT_TOKEN: 'not-a-token' });
  assert.notEqual(malformed.code, 0);
  assert.match(malformed.stderr, /WIKERN_AGENT_TOKEN is malformed/);
  assert.ok(!malformed.stderr.includes('not-a-token'), 'token value must not be echoed');

  const missing = await runToExit(['--tenant', TENANT], {});
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /WIKERN_AGENT_TOKEN is required/);

  const withTenantFlag = await runToExit(['--tenant', TENANT], { WIKERN_AGENT_TOKEN: valid.token });
  assert.notEqual(withTenantFlag.code, 0);
  assert.match(withTenantFlag.stderr, /cannot be combined/);
  assert.ok(!withTenantFlag.stderr.includes(valid.token), 'token must not be echoed');

  const withAgentFlag = await runToExit(['--agent-id', valid.agentId], {
    WIKERN_AGENT_TOKEN: valid.token,
  });
  assert.notEqual(withAgentFlag.code, 0);
  assert.match(withAgentFlag.stderr, /cannot be combined/);

  const expired = await issueFor('MCP Expired Agent', 'mcp-expired', ['*'], new Date(Date.now() - 60_000));
  const expiredExit = await runToExit([], { WIKERN_AGENT_TOKEN: expired.token });
  assert.notEqual(expiredExit.code, 0);
  assert.match(expiredExit.stderr, /invalid, expired, or revoked/);
  assert.ok(!expiredExit.stderr.includes(expired.token), 'token must not be echoed');

  await withTenant(pool, TENANT, (uow) => revokeCredential(uow, valid.credentialId));
  const revokedExit = await runToExit([], { WIKERN_AGENT_TOKEN: valid.token });
  assert.notEqual(revokedExit.code, 0);
  assert.match(revokedExit.stderr, /invalid, expired, or revoked/);

  const productionDevFlag = await runToExit(['--tenant', TENANT], {
    NODE_ENV: 'production',
    ALLOW_HEADER_TENANT: 'true',
  });
  assert.notEqual(productionDevFlag.code, 0);
  assert.match(productionDevFlag.stderr, /ALLOW_HEADER_TENANT must not be enabled in production/);
});

test('gated dev --tenant fallback still runs locally when ALLOW_HEADER_TENANT=true', async () => {
  const client = new McpClient({
    args: ['--tenant', TENANT],
    env: { ALLOW_HEADER_TENANT: 'true' },
  });
  try {
    await client.initialize();
    const listed = await callTool(client, 'list_pages', { limit: 5 });
    assert.equal(listed.isError, false, listed.text);
  } finally {
    await client.close();
  }
});
