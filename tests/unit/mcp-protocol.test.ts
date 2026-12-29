/**
 * MCP protocol surface: framing, dispatch and error containment.
 *
 * Uses a fake operations object, so no database or subprocess is involved.
 * The point is that every tool call routes to the right operation with validated
 * arguments, notifications produce no response, and tool failures stay inside a
 * tool result without leaking unexpected internals.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import { createMcpServer, runStdioServer } from '../../apps/mcp/src/protocol.ts';
import {
  TOOL_DEFINITIONS,
  type WikiOperations,
} from '../../apps/mcp/src/tools.ts';

interface Calls {
  ingestSource: unknown[];
  updateWiki: unknown[];
  queryWiki: unknown[];
  readPage: unknown[];
  readVersion: unknown[];
  saveDiscovery: unknown[];
  listPages: unknown[];
  listSources: unknown[];
  readReceipt: unknown[];
}

function fakeOperations(overrides: Partial<WikiOperations> = {}): { ops: WikiOperations; calls: Calls } {
  const calls: Calls = {
    ingestSource: [],
    updateWiki: [],
    queryWiki: [],
    readPage: [],
    readVersion: [],
    saveDiscovery: [],
    listPages: [],
    listSources: [],
    readReceipt: [],
  };
  const ops: WikiOperations = {
    ingestSource: (args) => {
      calls.ingestSource.push(args);
      return Promise.resolve({ created: true, source: { id: 's1' } });
    },
    updateWiki: (args) => {
      calls.updateWiki.push(args);
      return Promise.resolve({ created: true });
    },
    queryWiki: (args) => {
      calls.queryWiki.push(args);
      return Promise.resolve({ citations: [], receiptId: 'r1' });
    },
    readPage: (args) => {
      calls.readPage.push(args);
      return Promise.resolve({ slug: args.slug });
    },
    readVersion: (args) => {
      calls.readVersion.push(args);
      return Promise.resolve({ versionId: args.versionId });
    },
    saveDiscovery: (args) => {
      calls.saveDiscovery.push(args);
      return Promise.resolve({ created: true });
    },
    listPages: (args) => {
      calls.listPages.push(args);
      return Promise.resolve({ pages: [] });
    },
    listSources: (args) => {
      calls.listSources.push(args);
      return Promise.resolve({ sources: [] });
    },
    readReceipt: (args) => {
      calls.readReceipt.push(args);
      return Promise.resolve({ id: args.receiptId });
    },
    ...overrides,
  };
  return { ops, calls };
}

const SOURCE_ID = '11111111-1111-7111-8111-111111111111';
const RECEIPT_ID = '33333333-3333-7333-8333-333333333333';

async function rpc(
  ops: WikiOperations,
  method: string,
  params?: unknown,
  id: string | number | null | undefined = 1,
): Promise<Record<string, unknown> | null> {
  const server = createMcpServer({ operations: ops });
  const request: Record<string, unknown> = { jsonrpc: '2.0', method };
  if (id !== undefined) request['id'] = id;
  if (params !== undefined) request['params'] = params;
  return (await server.handleMessage(request)) as Record<string, unknown> | null;
}

test('initialize negotiates a supported protocol version and advertises tools', async () => {
  const { ops } = fakeOperations();
  const known = await rpc(ops, 'initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  });
  assert.ok(known !== null);
  const result = known['result'] as Record<string, unknown>;
  assert.equal(result['protocolVersion'], '2024-11-05');
  assert.deepEqual(result['capabilities'], { tools: {} });
  assert.equal((result['serverInfo'] as Record<string, unknown>)['name'], 'wikern');

  const unknown = await rpc(ops, 'initialize', { protocolVersion: '1999-01-01' });
  assert.ok(unknown !== null);
  assert.equal((unknown['result'] as Record<string, unknown>)['protocolVersion'], '2025-06-18');
});

test('notifications produce no response', async () => {
  const { ops } = fakeOperations();
  const server = createMcpServer({ operations: ops });
  const response = await server.handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(response, null);
});

test('tools/list exposes every tool with an object input schema', async () => {
  const { ops } = fakeOperations();
  const response = await rpc(ops, 'tools/list', {}, 'list-1');
  assert.ok(response !== null);
  const tools = (response['result'] as { tools: Array<{ name: string; inputSchema: { type: string } }> }).tools;
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    [
      'ingest_source',
      'list_pages',
      'list_sources',
      'query_wiki',
      'read_page',
      'read_receipt',
      'read_version',
      'save_discovery',
      'update_wiki',
    ],
  );
  for (const tool of tools) assert.equal(tool.inputSchema.type, 'object');
  assert.equal(TOOL_DEFINITIONS.length, 9);
});

test('query_wiki dispatches parsed arguments and returns JSON text content', async () => {
  const { ops, calls } = fakeOperations();
  const response = await rpc(ops, 'tools/call', {
    name: 'query_wiki',
    arguments: { query: 'deploy', limit: 3 },
  });
  assert.ok(response !== null);
  const result = response['result'] as { content: Array<{ type: string; text: string }> };
  assert.deepEqual(calls.queryWiki, [{ query: 'deploy', limit: 3 }]);
  assert.equal(result.content[0]?.type, 'text');
  assert.deepEqual(JSON.parse(result.content[0]!.text), { citations: [], receiptId: 'r1' });
});

test('uuid and unknown-argument validation fails as a tool error, not a crash', async () => {
  const { ops, calls } = fakeOperations();
  const response = await rpc(ops, 'tools/call', {
    name: 'update_wiki',
    arguments: { sourceId: 'not-a-uuid' },
  });
  assert.ok(response !== null);
  const result = response['result'] as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(result.isError, true);
  assert.match(result.content[0]!.text, /invalid_arguments: sourceId must be a well-formed UUID/);
  assert.equal(calls.updateWiki.length, 0);

  const extra = await rpc(ops, 'tools/call', {
    name: 'ingest_source',
    arguments: { title: 'x', content: 'y', surprise: true },
  });
  assert.ok(extra !== null);
  const extraResult = extra['result'] as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(extraResult.isError, true);
  assert.match(extraResult.content[0]!.text, /unknown argument: surprise/);
});

test('a domain error keeps its code and message; an internal error stays opaque', async () => {
  const { ops } = fakeOperations({
    readPage: () => Promise.reject(Object.assign(new Error('page not found: nope'), { code: 'page_not_found' })),
    readVersion: () => Promise.reject(new TypeError('cannot read properties of undefined')),
  });

  const domain = await rpc(ops, 'tools/call', { name: 'read_page', arguments: { slug: 'nope' } });
  assert.ok(domain !== null);
  const domainResult = domain['result'] as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(domainResult.isError, true);
  assert.match(domainResult.content[0]!.text, /^page_not_found: page not found: nope$/);

  const internal = await rpc(ops, 'tools/call', {
    name: 'read_version',
    arguments: { versionId: SOURCE_ID },
  });
  assert.ok(internal !== null);
  const internalResult = internal['result'] as { isError?: boolean; content: Array<{ text: string }> };
  assert.equal(internalResult.isError, true);
  assert.equal(internalResult.content[0]!.text, 'internal_error: tool execution failed');
});

test('unknown tool, unknown method and malformed requests use JSON-RPC errors', async () => {
  const { ops } = fakeOperations();

  const unknownTool = await rpc(ops, 'tools/call', { name: 'drop_tables', arguments: {} });
  assert.deepEqual(unknownTool?.['error'], { code: -32602, message: 'unknown tool: drop_tables' });

  const unknownMethod = await rpc(ops, 'resources/list', {});
  assert.equal((unknownMethod?.['error'] as { code: number }).code, -32601);

  const server = createMcpServer({ operations: ops });
  const malformed = await server.handleMessage({ method: 'ping' });
  assert.equal((malformed?.error as { code: number }).code, -32600);
});

test('stdio transport frames parse errors and skips notifications', async () => {
  const { ops } = fakeOperations();
  const server = createMcpServer({ operations: ops });
  const input = Readable.from([
    '{not json}\n',
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n',
    JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }) + '\n',
  ]);
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));

  await runStdioServer(input, output, server);

  const lines = chunks.join('').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(lines.length, 2);
  assert.equal((lines[0]?.['error'] as { code: number }).code, -32700);
  assert.deepEqual(lines[1], { jsonrpc: '2.0', id: 7, result: {} });
});

test('read_receipt dispatches with a valid uuid', async () => {
  const { ops, calls } = fakeOperations();
  const response = await rpc(ops, 'tools/call', {
    name: 'read_receipt',
    arguments: { receiptId: RECEIPT_ID },
  });
  assert.ok(response !== null);
  assert.deepEqual(calls.readReceipt, [{ receiptId: RECEIPT_ID }]);
});
