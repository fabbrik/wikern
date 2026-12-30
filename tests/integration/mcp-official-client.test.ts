/**
 * Compatibility check with the official MCP TypeScript SDK client.
 *
 * The `apps/mcp` server implements the tools-only stdio JSON-RPC subset without
 * depending on the SDK. Framework clients do depend on official protocol
 * clients, so this test drives the real server with `@modelcontextprotocol/sdk`
 * to catch protocol drift before an external framework hits it.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) and migrations applied.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';
const REPO_ROOT = new URL('../../', import.meta.url).pathname;

const TENANT = '018f3a1c-0000-7000-8000-0000000012cc';

let worker: pg.Client;

before(async () => {
  worker = new pg.Client({ connectionString: WORKER_URL });
  await worker.connect();
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [TENANT]);
  await worker.query(
    `INSERT INTO organizations (id, tenant_id, name) VALUES ($1, $1, 'Official SDK client');`,
    [TENANT],
  );
});

after(async () => {
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [TENANT]);
  await worker.end();
});

function parseToolResult(result: unknown): Record<string, unknown> {
  const shaped = result as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
  assert.notEqual(shaped.isError, true);
  const text = shaped.content?.find((block) => block.type === 'text')?.text;
  assert.ok(text !== undefined, 'tool result must contain a text block');
  return JSON.parse(text) as Record<string, unknown>;
}

test('the official MCP SDK client completes the wiki loop against apps/mcp', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['apps/mcp/src/main.ts', '--tenant', TENANT],
    cwd: REPO_ROOT,
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
      DATABASE_URL: APP_URL,
      VALKEY_URL: 'redis://valkey:6379',
      OBJECT_STORAGE_ENDPOINT: 'http://minio:9000',
      OBJECT_STORAGE_BUCKET: 'wikern-attachments',
      OBJECT_STORAGE_ACCESS_KEY_ID: 'wikern_dev',
      OBJECT_STORAGE_SECRET_ACCESS_KEY: 'wikern_dev_only',
      PORT: '3001',
      ALLOW_HEADER_TENANT: 'true',
    },
    stderr: 'pipe',
  });

  const client = new Client({ name: 'official-sdk-test', version: '1.0.0' });
  try {
    await client.connect(transport);

    assert.equal(client.getServerVersion()?.name, 'wikern');
    assert.ok(client.getServerCapabilities()?.tools !== undefined);

    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const expected of [
      'ingest_source',
      'update_wiki',
      'query_wiki',
      'read_page',
      'read_version',
      'save_discovery',
      'list_pages',
      'list_sources',
      'read_receipt',
    ]) {
      assert.ok(names.includes(expected), `missing tool: ${expected}`);
    }

    const ingested = parseToolResult(
      await client.callTool({
        name: 'ingest_source',
        arguments: {
          title: 'SDK Compatibility Notes',
          content: 'Official MCP clients can drive the wiki loop over stdio.',
        },
      }),
    );
    const sourceId = (ingested['source'] as { id: string }).id;

    const updated = parseToolResult(
      await client.callTool({ name: 'update_wiki', arguments: { sourceId } }),
    );
    const page = updated['page'] as { slug: string; versionId: string; versionNumber: number };
    assert.equal(page.slug, 'sdk-compatibility-notes');
    assert.equal(page.versionNumber, 1);

    const queried = parseToolResult(
      await client.callTool({
        name: 'query_wiki',
        arguments: { query: 'official MCP clients wiki loop', limit: 5 },
      }),
    );
    const citations = queried['citations'] as Array<{ slug: string; versionId: string }>;
    assert.ok(citations.some((citation) => citation.versionId === page.versionId));
    assert.equal(queried['mode'], 'lexical');

    const receipt = parseToolResult(
      await client.callTool({
        name: 'read_receipt',
        arguments: { receiptId: queried['receiptId'] },
      }),
    );
    const hits = receipt['hits'] as Array<{ versionId: string }>;
    assert.ok(hits.some((hit) => hit.versionId === page.versionId));

    const saved = parseToolResult(
      await client.callTool({
        name: 'save_discovery',
        arguments: {
          slug: page.slug,
          title: 'SDK Compatibility Notes',
          body: 'Official MCP clients can drive the wiki loop over stdio.\n\nSaved discovery.',
          expectedVersionId: page.versionId,
        },
      }),
    );
    assert.equal((saved['page'] as { versionNumber: number }).versionNumber, 2);

    // A tool-level error is surfaced as isError rather than a protocol failure.
    const invalid = await client.callTool({
      name: 'update_wiki',
      arguments: { sourceId: 'not-a-uuid' },
    });
    assert.equal(invalid.isError, true);

    const ping = await client.ping();
    assert.deepEqual(ping, {});
  } finally {
    await client.close();
  }
});
