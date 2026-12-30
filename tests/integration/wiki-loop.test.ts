/**
 * The wiki loop, end to end, against real Postgres and the real MCP surface.
 *
 * Covers the product's core promise:
 *
 *   ingest a source  →  derive a cited wiki page  →  query with version-pinned
 *   evidence and a replayable receipt  →  save findings back as versions
 *
 * and proves the MCP stdio server is a working transport over that loop rather
 * than a separate implementation. No embedding provider is configured, so query
 * results are honestly reported as lexical.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) and migrations applied.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { withTenant } from '../../packages/shared/src/index.ts';
import {
  ingestWikiSource,
  updateWikiFromSource,
  queryWiki,
  saveDiscovery,
  InvalidWikiInputError,
} from '../../packages/wiki/src/index.ts';
import { sourcesForPage } from '../../packages/ingestion/src/index.ts';
import {
  backlinks,
  outboundLinks,
  readPage,
  readVersion,
  PageNotFoundError,
  StaleEditError,
} from '../../packages/knowledge/src/index.ts';
import { readReceipt, ReceiptNotFoundError } from '../../packages/retrieval/src/index.ts';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';
const REPO_ROOT = new URL('../../', import.meta.url).pathname;

const TENANT_A = '018f3a1c-0000-7000-8000-0000000012aa';
const TENANT_B = '018f3a1c-0000-7000-8000-0000000012bb';

let app: pg.Pool;
let worker: pg.Client;

before(async () => {
  app = new pg.Pool({ connectionString: APP_URL, max: 5 });
  worker = new pg.Client({ connectionString: WORKER_URL });
  await worker.connect();
  await worker.query('DELETE FROM organizations WHERE tenant_id = ANY($1::uuid[]);', [[TENANT_A, TENANT_B]]);
  await worker.query(
    `INSERT INTO organizations (id, tenant_id, name) VALUES ($1, $1, 'Loop A'), ($2, $2, 'Loop B');`,
    [TENANT_A, TENANT_B],
  );
});

after(async () => {
  await worker.query('DELETE FROM organizations WHERE tenant_id = ANY($1::uuid[]);', [[TENANT_A, TENANT_B]]);
  await app.end();
  await worker.end();
});

test('ingest → derive → cite → save, with provenance, idempotency and historical replay', async () => {
  // A link target exists before the source that references it is ingested, so
  // the derived page can attach a real link.
  await withTenant(app, TENANT_A, (uow) =>
    saveDiscovery(uow, {
      slug: 'runbook-rollback',
      title: 'Rollback Runbook',
      body: 'Roll back by restoring the previous release.',
    }),
  );

  const content = 'Deploy with `pnpm dev`. See [[runbook-rollback]] for recovery.';
  const first = await withTenant(app, TENANT_A, (uow) =>
    ingestWikiSource(uow, {
      title: 'Deployment Runbook',
      content,
      uri: 'https://example.test/deploy',
    }),
  );
  assert.equal(first.created, true);
  assert.equal(first.source.title, 'Deployment Runbook');

  // Re-ingesting identical material converges on the existing source.
  const duplicate = await withTenant(app, TENANT_A, (uow) =>
    ingestWikiSource(uow, { title: 'Deployment Runbook', content }),
  );
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.source.id, first.source.id);

  const created = await withTenant(app, TENANT_A, (uow) =>
    updateWikiFromSource(uow, { sourceId: first.source.id }),
  );
  assert.equal(created.created, true);
  assert.equal(created.updated, true);
  assert.equal(created.alreadyApplied, false);
  assert.equal(created.page.slug, 'deployment-runbook');
  assert.equal(created.page.versionNumber, 1);
  assert.equal(created.page.authorType, 'agent');
  assert.match(created.page.body, /Source: Deployment Runbook/);
  assert.match(created.page.body, new RegExp(first.source.id));
  assert.match(created.page.body, /pnpm dev/);
  assert.deepEqual(created.links, [{ toSlug: 'runbook-rollback', relation: 'related' }]);
  assert.deepEqual(created.unresolvedLinks, []);

  const provenance = await withTenant(app, TENANT_A, (uow) => sourcesForPage(uow, 'deployment-runbook'));
  assert.deepEqual(
    provenance.map((s) => s.id),
    [first.source.id],
  );

  const current = await withTenant(app, TENANT_A, async (uow) => {
    const page = await readPage(uow, 'deployment-runbook');
    const outbound = await outboundLinks(uow, page.versionId);
    return { page, outbound };
  });
  assert.equal(current.page.versionId, created.page.versionId);
  assert.deepEqual(
    current.outbound.map((l) => l.toSlug),
    ['runbook-rollback'],
  );

  // The link is visible from the other end too.
  const incoming = await withTenant(app, TENANT_A, (uow) => backlinks(uow, 'runbook-rollback'));
  assert.equal(incoming.length, 1);
  assert.equal(incoming[0]?.fromSlug, 'deployment-runbook');
  assert.equal(incoming[0]?.isCurrent, true);

  // Re-applying the same source is a no-op rather than a duplicate version.
  const replay = await withTenant(app, TENANT_A, (uow) =>
    updateWikiFromSource(uow, { sourceId: first.source.id }),
  );
  assert.equal(replay.alreadyApplied, true);
  assert.equal(replay.updated, false);
  assert.equal(replay.page.versionId, created.page.versionId);

  // A second source for the same page appends a version and preserves the first.
  const secondSource = await withTenant(app, TENANT_A, (uow) =>
    ingestWikiSource(uow, {
      title: 'Deployment Runbook',
      content: 'Use blue-green deploys and watch error rates for ten minutes.',
    }),
  );
  assert.equal(secondSource.created, true);
  assert.notEqual(secondSource.source.id, first.source.id);

  const updated = await withTenant(app, TENANT_A, (uow) =>
    updateWikiFromSource(uow, { sourceId: secondSource.source.id, slug: 'deployment-runbook' }),
  );
  assert.equal(updated.created, false);
  assert.equal(updated.updated, true);
  assert.equal(updated.page.versionNumber, 2);
  assert.equal(updated.page.parentVersionId, created.page.versionId);
  assert.match(updated.page.body, /pnpm dev/);
  assert.match(updated.page.body, /blue-green deploys/);
  assert.equal(
    (await withTenant(app, TENANT_A, (uow) => sourcesForPage(uow, 'deployment-runbook'))).length,
    2,
  );

  // Query returns version-pinned evidence and a receipt naming the same versions.
  const result = await withTenant(app, TENANT_A, (uow) =>
    queryWiki(uow, { query: 'blue-green deploys', limit: 5 }),
  );
  assert.equal(result.mode, 'lexical');
  assert.equal(result.degradedReason, null);
  assert.ok(result.receiptId !== null);
  const citation = result.citations.find((c) => c.slug === 'deployment-runbook');
  assert.ok(citation !== undefined, 'the derived page must be searchable');
  assert.equal(citation.index, result.citations.indexOf(citation) + 1);
  assert.equal(citation.versionId, updated.page.versionId);
  assert.equal(citation.versionNumber, 2);
  assert.match(citation.body, /blue-green deploys/);

  const receipt = await withTenant(app, TENANT_A, (uow) => readReceipt(uow, result.receiptId!));
  assert.equal(receipt.query, 'blue-green deploys');
  assert.equal(receipt.mode, 'lexical');
  assert.deepEqual(
    receipt.hits.map((h) => h.versionId),
    result.citations.map((c) => c.versionId),
  );

  // Evidence is append-only at the database, not only by application convention.
  await assert.rejects(
    () =>
      withTenant(app, TENANT_A, async (uow) => {
        await uow.client.query(`UPDATE source SET title = 'tampered' WHERE id = $1;`, [first.source.id]);
      }),
    /append-only/,
  );
  await assert.rejects(
    () =>
      withTenant(app, TENANT_A, async (uow) => {
        await uow.client.query(`UPDATE retrieval_receipt SET query = 'tampered' WHERE id = $1;`, [
          result.receiptId,
        ]);
      }),
    /append-only/,
  );

  // Moving the page on must not change what the receipt points at.
  const moved = await withTenant(app, TENANT_A, (uow) =>
    saveDiscovery(uow, {
      slug: 'deployment-runbook',
      title: 'Deployment Runbook',
      body: `${updated.page.body}\n\n## Notes\n\nAlways verify the rollback target.`,
      expectedVersionId: updated.page.versionId,
    }),
  );
  assert.equal(moved.created, false);
  assert.equal(moved.updated, true);
  assert.equal(moved.page.versionNumber, 3);

  const historical = await withTenant(app, TENANT_A, (uow) => readVersion(uow, citation.versionId));
  assert.equal(historical.versionNumber, 2);
  assert.match(historical.body, /blue-green deploys/);
  assert.doesNotMatch(historical.body, /verify the rollback target/);

  // Saving a discovery back is versioned and requires an explicit base version.
  const discovery = await withTenant(app, TENANT_A, (uow) =>
    saveDiscovery(uow, { slug: 'discovery-notes', title: 'Discovery Notes', body: 'Initial finding.' }),
  );
  assert.equal(discovery.created, true);
  assert.equal(discovery.page.versionNumber, 1);

  await assert.rejects(
    () =>
      withTenant(app, TENANT_A, (uow) =>
        saveDiscovery(uow, { slug: 'discovery-notes', title: 'Discovery Notes', body: 'Blind overwrite.' }),
      ),
    InvalidWikiInputError,
  );

  const discoveryV2 = await withTenant(app, TENANT_A, (uow) =>
    saveDiscovery(uow, {
      slug: 'discovery-notes',
      title: 'Discovery Notes',
      body: 'Initial finding.\n\nRefined finding.',
      expectedVersionId: discovery.page.versionId,
    }),
  );
  assert.equal(discoveryV2.page.versionNumber, 2);

  await assert.rejects(
    () =>
      withTenant(app, TENANT_A, (uow) =>
        saveDiscovery(uow, {
          slug: 'discovery-notes',
          title: 'Discovery Notes',
          body: 'Stale base.',
          expectedVersionId: discovery.page.versionId,
        }),
      ),
    StaleEditError,
  );

  // Every mutating step left an audit intent in the same transaction's outbox.
  const actions = await withTenant(app, TENANT_A, async (uow) => {
    const rows = (await uow.client.query(
      `SELECT payload->>'action' AS action FROM outbox WHERE kind = 'audit';`,
    )) as { rows: Array<{ action: string }> };
    return rows.rows.map((r) => r.action);
  });
  assert.ok(actions.includes('source.ingested'));
  assert.ok(actions.includes('page.created'));
  assert.ok(actions.includes('page.updated'));

  // Tenant isolation extends to every new table: tenant B sees nothing, even by id.
  const isolation = await withTenant(app, TENANT_B, async (uow) => {
    const counts = (await uow.client.query(
      `SELECT (SELECT count(*)::int FROM source)       AS sources,
              (SELECT count(*)::int FROM source_page)  AS source_pages,
              (SELECT count(*)::int FROM retrieval_receipt) AS receipts,
              (SELECT count(*)::int FROM retrieval_receipt_hit) AS hits;`,
    )) as { rows: Array<{ sources: number; source_pages: number; receipts: number; hits: number }> };
    const unreadable = await queryWiki(uow, { query: 'blue-green deploys' });
    return { counts: counts.rows[0], unreadable };
  });
  assert.deepEqual(isolation.counts, { sources: 0, source_pages: 0, receipts: 0, hits: 0 });
  assert.deepEqual(isolation.unreadable.citations, []);
  // The receipt for tenant A's query does exist — B's query wrote only its own.
  assert.notEqual(isolation.unreadable.receiptId, null);

  await assert.rejects(
    () => withTenant(app, TENANT_B, (uow) => readPage(uow, 'deployment-runbook')),
    PageNotFoundError,
  );
  await assert.rejects(
    () => withTenant(app, TENANT_B, (uow) => readReceipt(uow, result.receiptId!)),
    ReceiptNotFoundError,
  );
});

// --- MCP stdio surface ------------------------------------------------------

interface JsonRpcMessage {
  readonly id?: string | number | null;
  readonly result?: Record<string, unknown>;
  readonly error?: { code: number; message: string };
}

class McpClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, (message: JsonRpcMessage) => void>();
  private nextId = 1;
  readonly stderr: string[] = [];

  constructor(tenantId: string) {
    this.child = spawn(process.execPath, ['apps/mcp/src/main.ts', '--tenant', tenantId], {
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

  async callTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await this.request('tools/call', { name, arguments: args });
    assert.ok(response.error === undefined, `unexpected JSON-RPC error: ${JSON.stringify(response.error)}`);
    const result = response.result as { content: Array<{ type: string; text: string }>; isError?: boolean };
    assert.notEqual(result.isError, true, `tool ${name} failed: ${result.content[0]?.text}`);
    return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
  }

  async close(): Promise<void> {
    this.child.stdin.end();
    const exited = once(this.child, 'exit');
    const timeout = new Promise<'timeout'>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), 5_000);
      timer.unref();
    });
    const outcome = await Promise.race([exited, timeout]);
    if (outcome === 'timeout') this.child.kill('SIGKILL');
  }
}

test('the stdio MCP server drives the same loop over JSON-RPC', async () => {
  const client = new McpClient(TENANT_A);
  try {
    const init = await client.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'wiki-loop-test', version: '1' },
    });
    assert.equal(init.error, undefined);
    assert.equal((init.result?.['protocolVersion'] as string), '2025-06-18');
    assert.equal((init.result?.['serverInfo'] as { name: string }).name, 'wikern');

    const listed = await client.request('tools/list', {});
    const tools = (listed.result?.['tools'] as Array<{ name: string }>).map((t) => t.name);
    assert.ok(tools.includes('ingest_source'));
    assert.ok(tools.includes('update_wiki'));
    assert.ok(tools.includes('query_wiki'));
    assert.ok(tools.includes('save_discovery'));
    assert.ok(tools.includes('read_receipt'));

    const ingested = await client.callTool('ingest_source', {
      title: 'MCP Notes',
      content: 'Agents share one wiki through the MCP surface. Related: [[deployment-runbook]].',
    });
    const sourceId = (ingested['source'] as { id: string }).id;
    assert.equal(ingested['created'], true);

    const updated = await client.callTool('update_wiki', { sourceId });
    const page = updated['page'] as { slug: string; versionId: string; versionNumber: number; body: string };
    assert.equal(page.slug, 'mcp-notes');
    assert.equal(page.versionNumber, 1);
    assert.match(page.body, /Agents share one wiki/);
    assert.deepEqual(updated['links'], [{ toSlug: 'deployment-runbook', relation: 'related' }]);

    const queried = await client.callTool('query_wiki', { query: 'MCP surface agents wiki', limit: 5 });
    assert.equal(queried['mode'], 'lexical');
    const citations = queried['citations'] as Array<{ slug: string; versionId: string; body: string }>;
    const citation = citations.find((c) => c.slug === 'mcp-notes');
    assert.ok(citation !== undefined);
    assert.equal(citation.versionId, page.versionId);
    assert.match(citation.body, /MCP surface/);
    assert.ok(typeof queried['receiptId'] === 'string');

    const receipt = await client.callTool('read_receipt', { receiptId: queried['receiptId'] });
    assert.equal(receipt['query'], 'MCP surface agents wiki');
    const hits = receipt['hits'] as Array<{ versionId: string }>;
    assert.ok(hits.some((h) => h.versionId === page.versionId));

    // Reading a page includes both provenance and graph context.
    const read = await client.callTool('read_page', { slug: 'mcp-notes' });
    assert.equal(read['versionId'], page.versionId);
    const sources = read['sources'] as Array<{ id: string }>;
    assert.deepEqual(
      sources.map((s) => s.id),
      [sourceId],
    );
    const links = read['links'] as Array<{ toSlug: string }>;
    assert.deepEqual(
      links.map((l) => l.toSlug),
      ['deployment-runbook'],
    );

    const listedPages = await client.callTool('list_pages', { limit: 10 });
    const slugs = (listedPages['pages'] as Array<{ slug: string }>).map((p) => p.slug);
    assert.ok(slugs.includes('mcp-notes'));

    const listedSources = await client.callTool('list_sources', { limit: 10 });
    const sourceIds = (listedSources['sources'] as Array<{ id: string }>).map((s) => s.id);
    assert.ok(sourceIds.includes(sourceId));

    // Saving a discovery goes through the same versioned page path.
    const saved = await client.callTool('save_discovery', {
      slug: 'mcp-notes',
      title: 'MCP Notes',
      body: `${page.body}\n\nSaved discovery: receipts make citations replayable.`,
      expectedVersionId: page.versionId,
    });
    assert.equal((saved['page'] as { versionNumber: number }).versionNumber, 2);

    // The prior version remains readable and unchanged by id.
    const prior = await client.callTool('read_version', { versionId: page.versionId });
    assert.equal(prior['versionNumber'], 1);
    assert.equal(prior['body'], page.body);

    // A malformed argument is returned as a tool error, not a protocol crash.
    const bad = await client.request('tools/call', {
      name: 'update_wiki',
      arguments: { sourceId: 'not-a-uuid' },
    });
    const badResult = bad.result as { isError?: boolean; content: Array<{ text: string }> };
    assert.equal(badResult.isError, true);
    assert.match(badResult.content[0]!.text, /invalid_arguments/);

    // The server is still alive after a contained error.
    const ping = await client.request('ping');
    assert.deepEqual(ping.result, {});
  } finally {
    await client.close();
  }
});
