/**
 * HTTP wiki loop — real Fastify surface against Postgres and tenant RLS.
 *
 * Covers the same product loop as the MCP integration tests through the HTTP
 * contract: ingest → update → cited query → save discovery, with idempotency,
 * provenance, append-only versions, conflict errors, and cross-tenant isolation.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) with migrations applied.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer, API_PREFIX } from '../../apps/api/src/server.ts';
import { registerWikiRoutes } from '../../apps/api/src/routes/wiki.ts';
import { TENANT_HEADER } from '../../apps/api/src/tenant-context.ts';
import { IDEMPOTENCY_HEADER } from '../../apps/api/src/idempotency.ts';
import { MemoryRateLimitStore, setRateLimitStore } from '../../apps/api/src/rate-limit.ts';
import { loadConfig } from '../../packages/shared/src/index.ts';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';

const TENANT_A = '018f3a1c-0000-7000-8000-0000000013aa';
const TENANT_B = '018f3a1c-0000-7000-8000-0000000013bb';
const TENANT_C = '018f3a1c-0000-7000-8000-0000000013cc';
const ABSENT = '018f3a1c-0000-7000-8000-0000000013ff';

const env = {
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
};

let app: FastifyInstance;
let pool: pg.Pool;
let worker: pg.Client;

function headers(tenant: string, key?: string): Record<string, string> {
  return {
    [TENANT_HEADER]: tenant,
    ...(key !== undefined ? { [IDEMPOTENCY_HEADER]: key } : {}),
  };
}

async function post(
  path: string,
  tenant: string,
  key: string | undefined,
  payload: unknown,
): Promise<Awaited<ReturnType<FastifyInstance['inject']>>> {
  return app.inject({
    method: 'POST',
    url: `${API_PREFIX}${path}`,
    headers: headers(tenant, key),
    payload: payload as Record<string, unknown>,
  });
}

async function get(
  path: string,
  tenant?: string,
): Promise<Awaited<ReturnType<FastifyInstance['inject']>>> {
  return app.inject({
    method: 'GET',
    url: `${API_PREFIX}${path}`,
    headers: tenant === undefined ? {} : headers(tenant),
  });
}

function assertErrorShape(
  body: unknown,
  expectedCode: string,
): asserts body is { code: string; correlationId: string; retryable: boolean } {
  assert.ok(typeof body === 'object' && body !== null);
  const b = body as Record<string, unknown>;
  assert.deepEqual(Object.keys(b).sort(), ['code', 'correlationId', 'retryable']);
  assert.equal(b['code'], expectedCode);
  assert.equal(typeof b['correlationId'], 'string');
  assert.equal(b['retryable'], false);
}

async function cleanup(): Promise<void> {
  for (const tenant of [TENANT_A, TENANT_B, TENANT_C]) {
    await worker.query('DELETE FROM outbox WHERE tenant_id = $1;', [tenant]);
    await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [tenant]);
    await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [tenant]);
  }
}

before(async () => {
  setRateLimitStore(new MemoryRateLimitStore());
  pool = new pg.Pool({ connectionString: APP_URL, max: 5 });
  worker = new pg.Client({ connectionString: WORKER_URL });
  await worker.connect();
  await cleanup();
  await worker.query(
    `INSERT INTO organizations (id, tenant_id, name)
     VALUES ($1, $1, 'HTTP A'), ($2, $2, 'HTTP B'), ($3, $3, 'HTTP C');`,
    [TENANT_A, TENANT_B, TENANT_C],
  );

  app = await buildServer(loadConfig('api', env));
  registerWikiRoutes(app, pool);
  await app.ready();
});

after(async () => {
  await cleanup();
  await app.close();
  await pool.end();
  await worker.end();
});

test('HTTP wiki loop: ingest, update, query, save with idempotency and provenance', async () => {
  const key = (name: string): string => `http-${name}`;

  // Seed a link target first, through the same discovery endpoint.
  const rollback = await post(
    '/wiki/discoveries',
    TENANT_A,
    key('rollback-v1'),
    {
      slug: 'http-rollback',
      title: 'HTTP Rollback Runbook',
      body: 'Restore the previous release.',
    },
  );
  assert.equal(rollback.statusCode, 201);
  const rollbackBody = rollback.json() as {
    page: { pageId: string; versionId: string; versionNumber: number; slug: string };
    created: boolean;
    updated: boolean;
  };
  assert.equal(rollbackBody.created, true);
  assert.equal(rollbackBody.updated, true);
  assert.equal(rollbackBody.page.slug, 'http-rollback');
  assert.equal(rollbackBody.page.versionNumber, 1);

  const repeatedRollback = await post(
    '/wiki/discoveries',
    TENANT_A,
    key('rollback-v1'),
    {
      slug: 'http-rollback',
      title: 'HTTP Rollback Runbook',
      body: 'Restore the previous release.',
    },
  );
  assert.equal(repeatedRollback.statusCode, 201);
  assert.deepEqual(repeatedRollback.json(), rollbackBody, 'a replayed key must return the exact original response');

  const sourcePayload = {
    title: 'HTTP Deployment Runbook',
    content: 'Deploy with `pnpm dev`. See [[http-rollback]] for recovery.',
    uri: 'https://example.test/http-deploy',
  };

  const ingested = await post('/wiki/sources', TENANT_A, key('source-1'), sourcePayload);
  assert.equal(ingested.statusCode, 201);
  const ingestedBody = ingested.json() as {
    created: boolean;
    source: {
      id: string;
      title: string;
      contentType: string;
      uri: string | null;
      contentDigest: string;
      createdAt: string;
    };
  };
  assert.equal(ingestedBody.created, true);
  assert.equal(ingestedBody.source.title, sourcePayload.title);
  assert.equal(ingestedBody.source.contentType, 'text/markdown');
  assert.equal(ingestedBody.source.uri, sourcePayload.uri);
  assert.match(ingestedBody.source.contentDigest, /^[0-9a-f]{64}$/);
  assert.ok(!Number.isNaN(Date.parse(ingestedBody.source.createdAt)));
  assert.ok(!('content' in ingestedBody.source), 'source bodies are preserved, not echoed by the API');
  const sourceId = ingestedBody.source.id;

  const replayedIngest = await post('/wiki/sources', TENANT_A, key('source-1'), sourcePayload);
  assert.equal(replayedIngest.statusCode, 201);
  assert.deepEqual(replayedIngest.json(), ingestedBody);

  // A different key with identical material converges on the same source.
  const duplicateSource = await post('/wiki/sources', TENANT_A, key('source-1-dup'), sourcePayload);
  assert.equal(duplicateSource.statusCode, 200);
  const duplicateBody = duplicateSource.json() as typeof ingestedBody;
  assert.equal(duplicateBody.created, false);
  assert.equal(duplicateBody.source.id, sourceId);

  const sourceCount = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM source WHERE tenant_id = $1;',
    [TENANT_A],
  );
  assert.equal(sourceCount.rows[0]?.n, 1);

  const applied = await post(`/wiki/sources/${sourceId}/update`, TENANT_A, key('update-1'), {});
  assert.equal(applied.statusCode, 201);
  const appliedBody = applied.json() as {
    source: { id: string; title: string; contentDigest: string };
    page: {
      pageId: string;
      slug: string;
      versionId: string;
      versionNumber: number;
      title: string;
      body: string;
      contentDigest: string;
      parentVersionId: string | null;
      authorType: string;
      authorId: string;
      createdAt: string;
    };
    created: boolean;
    updated: boolean;
    alreadyApplied: boolean;
    synthesizer: string;
    links: Array<{ toSlug: string; relation: string }>;
    unresolvedLinks: string[];
  };
  assert.equal(appliedBody.source.id, sourceId);
  assert.equal(appliedBody.created, true);
  assert.equal(appliedBody.updated, true);
  assert.equal(appliedBody.alreadyApplied, false);
  assert.equal(appliedBody.synthesizer, 'extractive');
  assert.equal(appliedBody.page.slug, 'http-deployment-runbook');
  assert.equal(appliedBody.page.versionNumber, 1);
  assert.equal(appliedBody.page.parentVersionId, null);
  assert.equal(appliedBody.page.authorType, 'agent');
  assert.match(appliedBody.page.body, /Source: HTTP Deployment Runbook/);
  assert.match(appliedBody.page.body, new RegExp(sourceId));
  assert.deepEqual(appliedBody.links, [{ toSlug: 'http-rollback', relation: 'related' }]);
  assert.deepEqual(appliedBody.unresolvedLinks, []);
  const firstVersionId = appliedBody.page.versionId;

  const replayedApplied = await post(`/wiki/sources/${sourceId}/update`, TENANT_A, key('update-1'), {});
  assert.equal(replayedApplied.statusCode, 201);
  assert.deepEqual(replayedApplied.json(), appliedBody);

  const reapplied = await post(`/wiki/sources/${sourceId}/update`, TENANT_A, key('update-1-again'), {});
  assert.equal(reapplied.statusCode, 200);
  const reappliedBody = reapplied.json() as typeof appliedBody;
  assert.equal(reappliedBody.alreadyApplied, true);
  assert.equal(reappliedBody.created, false);
  assert.equal(reappliedBody.updated, false);
  assert.equal(reappliedBody.page.versionId, firstVersionId);

  const versionsAfterReplay = await worker.query<{ n: number }>(
    `SELECT count(*)::int AS n
     FROM page_version v JOIN page p ON p.id = v.page_id
     WHERE p.tenant_id = $1 AND p.slug = 'http-deployment-runbook';`,
    [TENANT_A],
  );
  assert.equal(versionsAfterReplay.rows[0]?.n, 1, 'replays must not inflate page history');

  // A second source appends a new immutable version and a second provenance edge.
  const secondSource = await post('/wiki/sources', TENANT_A, key('source-2'), {
    title: 'HTTP Deployment Runbook',
    content: 'Use blue-green deploys and watch error rates.',
  });
  assert.equal(secondSource.statusCode, 201);
  const secondSourceId = (secondSource.json() as { source: { id: string } }).source.id;
  assert.notEqual(secondSourceId, sourceId);

  const updated = await post(`/wiki/sources/${secondSourceId}/update`, TENANT_A, key('update-2'), {
    slug: 'http-deployment-runbook',
  });
  assert.equal(updated.statusCode, 200);
  const updatedBody = updated.json() as typeof appliedBody;
  assert.equal(updatedBody.created, false);
  assert.equal(updatedBody.updated, true);
  assert.equal(updatedBody.alreadyApplied, false);
  assert.equal(updatedBody.page.versionNumber, 2);
  assert.equal(updatedBody.page.parentVersionId, firstVersionId);
  assert.match(updatedBody.page.body, /pnpm dev/);
  assert.match(updatedBody.page.body, /blue-green deploys/);
  const secondVersionId = updatedBody.page.versionId;

  const provenance = await worker.query<{ n: number }>(
    `SELECT count(*)::int AS n
     FROM source_page sp JOIN page_version v ON v.id = sp.version_id
     JOIN page p ON p.id = v.page_id
     WHERE p.tenant_id = $1 AND p.slug = 'http-deployment-runbook';`,
    [TENANT_A],
  );
  assert.equal(provenance.rows[0]?.n, 2);

  const queryPayload = { query: 'blue-green deploys', limit: 5 };
  const queried = await post('/wiki/query', TENANT_A, key('query-1'), queryPayload);
  assert.equal(queried.statusCode, 200);
  const queriedBody = queried.json() as {
    query: string;
    mode: string;
    degradedReason: string | null;
    receiptId: string | null;
    citations: Array<{
      index: number;
      pageId: string;
      slug: string;
      title: string;
      versionId: string;
      versionNumber: number;
      score: number;
      snippet: string | null;
      lexicalRank: number | null;
      semanticRank: number | null;
      body: string;
    }>;
  };
  assert.equal(queriedBody.query, queryPayload.query);
  assert.equal(queriedBody.mode, 'lexical');
  assert.equal(queriedBody.degradedReason, null);
  assert.match(queriedBody.receiptId ?? '', /^[0-9a-f-]{36}$/);
  const citation = queriedBody.citations.find((c) => c.slug === 'http-deployment-runbook');
  assert.ok(citation !== undefined, 'the updated page must be searchable');
  assert.equal(citation.index, queriedBody.citations.indexOf(citation) + 1);
  assert.equal(citation.versionId, secondVersionId);
  assert.equal(citation.versionNumber, 2);
  assert.equal(citation.pageId, appliedBody.page.pageId);
  assert.match(citation.body, /blue-green deploys/);

  const replayedQuery = await post('/wiki/query', TENANT_A, key('query-1'), queryPayload);
  assert.equal(replayedQuery.statusCode, 200);
  assert.deepEqual(replayedQuery.json(), queriedBody, 'a replayed query must return the same receipt');

  const receiptCount = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM retrieval_receipt WHERE tenant_id = $1 AND id = $2;',
    [TENANT_A, queriedBody.receiptId],
  );
  assert.equal(receiptCount.rows[0]?.n, 1);

  // Saving a discovery update requires the current version; a stale base is a conflict.
  const discoveryV2 = await post('/wiki/discoveries', TENANT_A, key('rollback-v2'), {
    slug: 'http-rollback',
    title: 'HTTP Rollback Runbook',
    body: 'Restore the previous release. Verify health checks first.',
    expectedVersionId: rollbackBody.page.versionId,
  });
  assert.equal(discoveryV2.statusCode, 200);
  const discoveryV2Body = discoveryV2.json() as {
    page: { versionId: string; versionNumber: number };
    created: boolean;
    updated: boolean;
  };
  assert.equal(discoveryV2Body.created, false);
  assert.equal(discoveryV2Body.updated, true);
  assert.equal(discoveryV2Body.page.versionNumber, 2);

  const stale = await post('/wiki/discoveries', TENANT_A, key('rollback-stale'), {
    slug: 'http-rollback',
    title: 'HTTP Rollback Runbook',
    body: 'Stale overwrite.',
    expectedVersionId: rollbackBody.page.versionId,
  });
  assert.equal(stale.statusCode, 409);
  assertErrorShape(stale.json(), 'stale_edit');

  const missingBase = await post('/wiki/discoveries', TENANT_A, key('rollback-blind'), {
    slug: 'http-rollback',
    title: 'HTTP Rollback Runbook',
    body: 'Blind overwrite.',
  });
  assert.equal(missingBase.statusCode, 400);
  assertErrorShape(missingBase.json(), 'invalid_request');

  // Domain audit entries are written in the same transaction via the outbox
  // (AD-17) and chained into the audit ledger asynchronously.
  const actions = await worker.query<{ action: string }>(
    `SELECT DISTINCT payload->>'action' AS action
     FROM outbox
     WHERE tenant_id = $1 AND kind = 'audit';`,
    [TENANT_A],
  );
  const actionSet = new Set(actions.rows.map((r) => r.action));
  for (const expected of ['source.ingested', 'page.created', 'page.updated']) {
    assert.ok(actionSet.has(expected), `missing audit action ${expected}; got ${[...actionSet].join(', ')}`);
  }
});

test('HTTP wiki API enforces payload conflicts and tenant isolation', async () => {
  // A key reused with different content is rejected rather than replaying the wrong answer.
  const first = await post('/wiki/sources', TENANT_B, 'http-shared-key', {
    title: 'Tenant B Source',
    content: 'tenant-b-unique-token alpha',
  });
  assert.equal(first.statusCode, 201);
  const sourceBId = (first.json() as { source: { id: string } }).source.id;

  const reused = await post('/wiki/sources', TENANT_B, 'http-shared-key', {
    title: 'Tenant B Source',
    content: 'tenant-b-unique-token beta',
  });
  assert.equal(reused.statusCode, 409);
  assertErrorShape(reused.json(), 'idempotency_key_reuse');

  // The same key in another tenant is separate state and returns its own response.
  const sameKeyOtherTenant = await post('/wiki/sources', TENANT_A, 'http-shared-key', {
    title: 'Tenant A Source',
    content: 'tenant-a-unique-token',
  });
  assert.equal(sameKeyOtherTenant.statusCode, 201);
  const sourceAId = (sameKeyOtherTenant.json() as { source: { id: string } }).source.id;
  assert.notEqual(sourceAId, sourceBId);

  // Tenant A applying tenant B's source by id sees only absence.
  const crossTenantUpdate = await post(`/wiki/sources/${sourceBId}/update`, TENANT_A, 'http-cross-update', {});
  assert.equal(crossTenantUpdate.statusCode, 404);
  assertErrorShape(crossTenantUpdate.json(), 'not_found');

  // Unknown source in the caller's own tenant is indistinguishable.
  const absentUpdate = await post(`/wiki/sources/${ABSENT}/update`, TENANT_A, 'http-absent-update', {});
  assert.equal(absentUpdate.statusCode, 404);
  assertErrorShape(absentUpdate.json(), 'not_found');

  // Tenant A derives a page; tenant B cannot query or overwrite it.
  const sourceAUpdate = await post(`/wiki/sources/${sourceAId}/update`, TENANT_A, 'http-a-update', {});
  assert.equal(sourceAUpdate.statusCode, 201);
  const pageA = (sourceAUpdate.json() as { page: { slug: string; versionId: string } }).page;

  const queryB = await post('/wiki/query', TENANT_B, 'http-b-query', {
    query: 'tenant-a-unique-token',
  });
  assert.equal(queryB.statusCode, 200);
  const queryBBody = queryB.json() as { citations: unknown[] };
  assert.equal(queryBBody.citations.length, 0, "tenant B must not see tenant A's page");

  // Slugs are unique per tenant, not globally: B can create its own page with A's slug.
  const sameSlugB = await post('/wiki/discoveries', TENANT_B, 'http-b-same-slug', {
    slug: pageA.slug,
    title: 'Tenant B Page',
    body: 'Separate tenant content.',
  });
  assert.equal(sameSlugB.statusCode, 201);
  const sameSlugBody = sameSlugB.json() as { page: { versionId: string; versionNumber: number } };
  assert.notEqual(sameSlugBody.page.versionId, pageA.versionId);
  assert.equal(sameSlugBody.page.versionNumber, 1);
});

test('concurrent idempotent wiki writes serialize without duplicate effects', async () => {
  const payload = {
    slug: 'concurrent-discovery',
    title: 'Concurrent Discovery',
    body: 'Written by concurrent retries.',
  };
  const [first, second] = await Promise.all([
    post('/wiki/discoveries', TENANT_C, 'concurrent-write-key', payload),
    post('/wiki/discoveries', TENANT_C, 'concurrent-write-key', payload),
  ]);
  assert.equal(first.statusCode, 201);
  assert.equal(second.statusCode, 201);
  assert.deepEqual(second.json(), first.json(), 'the waiter must replay the stored response');

  const versions = await worker.query<{ n: number }>(
    `SELECT count(*)::int AS n
     FROM page_version v JOIN page p ON p.id = v.page_id
     WHERE p.tenant_id = $1 AND p.slug = $2;`,
    [TENANT_C, 'concurrent-discovery'],
  );
  assert.equal(versions.rows[0]?.n, 1, 'concurrent retries must not append a second version');
  const keys = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM idempotency_key WHERE tenant_id = $1 AND key = $2;',
    [TENANT_C, 'concurrent-write-key'],
  );
  assert.equal(keys.rows[0]?.n, 1);

  // Different bodies under the same concurrent key: one effect, one mismatch.
  const [one, two] = await Promise.all([
    post('/wiki/discoveries', TENANT_C, 'concurrent-mismatch-key', {
      slug: 'concurrent-mismatch',
      title: 'Concurrent Mismatch',
      body: 'First content.',
    }),
    post('/wiki/discoveries', TENANT_C, 'concurrent-mismatch-key', {
      slug: 'concurrent-mismatch',
      title: 'Concurrent Mismatch',
      body: 'Second content.',
    }),
  ]);
  assert.deepEqual([one.statusCode, two.statusCode].sort((a, b) => a - b), [201, 409]);
  const conflict = one.statusCode === 409 ? one : two;
  assertErrorShape(conflict.json(), 'idempotency_key_reuse');
  const mismatchVersions = await worker.query<{ n: number }>(
    `SELECT count(*)::int AS n
     FROM page_version v JOIN page p ON p.id = v.page_id
     WHERE p.tenant_id = $1 AND p.slug = $2;`,
    [TENANT_C, 'concurrent-mismatch'],
  );
  assert.equal(mismatchVersions.rows[0]?.n, 1);
});

test('HTTP wiki reads: pages, versions, sources, receipts, provenance, and isolation', async () => {
  const key = (name: string): string => `http-read-${name}`;

  // Seed a link target, then derive a page from two sources so it has two
  // immutable versions, two provenance edges, and an outbound link.
  const target = await post('/wiki/discoveries', TENANT_C, key('target-v1'), {
    slug: 'read-target',
    title: 'Read Target',
    body: 'Target page for backlink checks.',
  });
  assert.equal(target.statusCode, 201);
  const targetBody = target.json() as { page: { pageId: string; versionId: string } };

  const source1 = await post('/wiki/sources', TENANT_C, key('source-1'), {
    title: 'Read Deployment Guide',
    content: 'Use `pnpm deploy` and see [[read-target]] for recovery.',
    uri: 'https://example.test/read-deploy',
  });
  assert.equal(source1.statusCode, 201);
  const source1Id = (source1.json() as { source: { id: string } }).source.id;

  const applied1 = await post(`/wiki/sources/${source1Id}/update`, TENANT_C, key('apply-1'), {
    slug: 'read-deployment-guide',
  });
  assert.equal(applied1.statusCode, 201);
  const applied1Body = applied1.json() as {
    page: { pageId: string; versionId: string; versionNumber: number; parentVersionId: string | null };
  };
  const version1Id = applied1Body.page.versionId;
  assert.equal(applied1Body.page.versionNumber, 1);
  assert.equal(applied1Body.page.parentVersionId, null);

  const source2 = await post('/wiki/sources', TENANT_C, key('source-2'), {
    title: 'Read Deployment Guide',
    content: 'Blue-green rollout notes with [[read-target]] for rollback.',
  });
  assert.equal(source2.statusCode, 201);
  const source2Id = (source2.json() as { source: { id: string } }).source.id;

  const applied2 = await post(`/wiki/sources/${source2Id}/update`, TENANT_C, key('apply-2'), {
    slug: 'read-deployment-guide',
  });
  assert.equal(applied2.statusCode, 200);
  const applied2Body = applied2.json() as {
    page: { pageId: string; versionId: string; versionNumber: number; parentVersionId: string | null };
  };
  const version2Id = applied2Body.page.versionId;
  assert.equal(applied2Body.page.versionNumber, 2);
  assert.equal(applied2Body.page.parentVersionId, version1Id);

  // Page list: summaries only, limit respected, no Idempotency-Key required.
  const pageList = await get('/wiki/pages?limit=2', TENANT_C);
  assert.equal(pageList.statusCode, 200);
  const pageListBody = pageList.json() as {
    pages: Array<{
      pageId: string;
      slug: string;
      versionId: string;
      versionNumber: number;
      title: string;
      updatedAt: string;
    }>;
  };
  assert.equal(pageListBody.pages.length, 2);
  assert.deepEqual(
    pageListBody.pages.map((p) => p.slug).sort(),
    ['read-deployment-guide', 'read-target'],
  );
  const listedGuide = pageListBody.pages.find((p) => p.slug === 'read-deployment-guide');
  assert.ok(listedGuide !== undefined);
  assert.equal(listedGuide.versionId, version2Id);
  assert.equal(listedGuide.versionNumber, 2);
  assert.ok(!('body' in listedGuide), 'page summaries must not include bodies');
  assert.ok(!Number.isNaN(Date.parse(listedGuide.updatedAt)));

  const limitedPages = await get('/wiki/pages?limit=1', TENANT_C);
  assert.equal(limitedPages.statusCode, 200);
  assert.equal((limitedPages.json() as { pages: unknown[] }).pages.length, 1);

  // Current page detail: sources/link/backlink summaries and no source bodies.
  const guide = await get('/wiki/pages/read-deployment-guide', TENANT_C);
  assert.equal(guide.statusCode, 200);
  const guideBody = guide.json() as {
    pageId: string;
    slug: string;
    versionId: string;
    versionNumber: number;
    title: string;
    body: string;
    contentDigest: string;
    parentVersionId: string | null;
    authorType: string;
    authorId: string;
    createdAt: string;
    sources: Array<{
      id: string;
      title: string;
      contentType: string;
      uri: string | null;
      contentDigest: string;
      createdAt: string;
    }>;
    links: Array<{ toSlug: string; relation: string; createdAt: string }>;
    backlinks: unknown[];
  };
  assert.equal(guideBody.pageId, applied1Body.page.pageId);
  assert.equal(guideBody.slug, 'read-deployment-guide');
  assert.equal(guideBody.versionId, version2Id);
  assert.equal(guideBody.versionNumber, 2);
  assert.equal(guideBody.parentVersionId, version1Id);
  assert.equal(guideBody.authorType, 'agent');
  assert.match(guideBody.body, /Blue-green rollout notes/);
  assert.match(guideBody.contentDigest, /^[0-9a-f]{64}$/);
  assert.deepEqual(
    guideBody.sources.map((s) => s.id).sort(),
    [source1Id, source2Id].sort(),
  );
  for (const source of guideBody.sources) {
    assert.ok(!('content' in source), 'source summaries in page detail must not include bodies');
    assert.match(source.contentDigest, /^[0-9a-f]{64}$/);
    assert.ok(!Number.isNaN(Date.parse(source.createdAt)));
  }
  assert.equal(guideBody.links.length, 1);
  assert.equal(guideBody.links[0]?.toSlug, 'read-target');
  assert.equal(guideBody.links[0]?.relation, 'related');
  assert.ok(!Number.isNaN(Date.parse(guideBody.links[0]?.createdAt ?? '')));
  assert.deepEqual(guideBody.backlinks, []);

  // Backlinks appear on the target page and point at the current guide version.
  const targetPage = await get('/wiki/pages/read-target', TENANT_C);
  assert.equal(targetPage.statusCode, 200);
  const targetDetail = targetPage.json() as {
    pageId: string;
    versionId: string;
    sources: unknown[];
    links: unknown[];
    backlinks: Array<{
      fromPageId: string;
      fromSlug: string;
      fromVersionId: string;
      fromVersionNumber: number;
      relation: string;
      isCurrent: boolean;
    }>;
  };
  assert.equal(targetDetail.pageId, targetBody.page.pageId);
  assert.equal(targetDetail.versionId, targetBody.page.versionId);
  assert.deepEqual(targetDetail.sources, []);
  assert.deepEqual(targetDetail.links, []);
  assert.equal(targetDetail.backlinks.length, 2);
  assert.deepEqual(targetDetail.backlinks, [
    {
      fromPageId: applied1Body.page.pageId,
      fromSlug: 'read-deployment-guide',
      fromVersionId: version2Id,
      fromVersionNumber: 2,
      relation: 'related',
      isCurrent: true,
    },
    {
      fromPageId: applied1Body.page.pageId,
      fromSlug: 'read-deployment-guide',
      fromVersionId: version1Id,
      fromVersionNumber: 1,
      relation: 'related',
      isCurrent: false,
    },
  ]);

  // Exact version reads remain pinned to their original content.
  const v1 = await get(`/wiki/versions/${version1Id}`, TENANT_C);
  assert.equal(v1.statusCode, 200);
  const v1Body = v1.json() as {
    versionId: string;
    versionNumber: number;
    parentVersionId: string | null;
    body: string;
  };
  assert.equal(v1Body.versionId, version1Id);
  assert.equal(v1Body.versionNumber, 1);
  assert.equal(v1Body.parentVersionId, null);
  assert.match(v1Body.body, /pnpm deploy/);
  assert.ok(!v1Body.body.includes('Blue-green rollout notes'));

  const v2 = await get(`/wiki/versions/${version2Id}`, TENANT_C);
  assert.equal(v2.statusCode, 200);
  const v2Body = v2.json() as {
    versionId: string;
    versionNumber: number;
    parentVersionId: string | null;
    body: string;
  };
  assert.equal(v2Body.versionId, version2Id);
  assert.equal(v2Body.versionNumber, 2);
  assert.equal(v2Body.parentVersionId, version1Id);
  assert.match(v2Body.body, /Blue-green rollout notes/);

  // Page history: newest first, bodies omitted, limit enforced.
  const history = await get('/wiki/pages/read-deployment-guide/history?limit=10', TENANT_C);
  assert.equal(history.statusCode, 200);
  const historyBody = history.json() as {
    versions: Array<{
      versionId: string;
      versionNumber: number;
      title: string;
      contentDigest: string;
      authorType: string;
      authorId: string;
      createdAt: string;
    }>;
  };
  assert.equal(historyBody.versions.length, 2);
  assert.equal(historyBody.versions[0]?.versionId, version2Id);
  assert.equal(historyBody.versions[0]?.versionNumber, 2);
  assert.equal(historyBody.versions[0]?.contentDigest, guideBody.contentDigest);
  assert.equal(historyBody.versions[0]?.title, 'Read Deployment Guide');
  assert.equal(historyBody.versions[0]?.authorType, 'agent');
  assert.equal(historyBody.versions[0]?.authorId, guideBody.authorId);
  assert.ok(!Number.isNaN(Date.parse(historyBody.versions[0]?.createdAt ?? '')));
  assert.ok(!('body' in (historyBody.versions[0] as object)), 'history entries must not include bodies');
  assert.equal(historyBody.versions[1]?.versionId, version1Id);
  assert.equal(historyBody.versions[1]?.versionNumber, 1);

  const historyLimited = await get('/wiki/pages/read-deployment-guide/history?limit=1', TENANT_C);
  assert.equal(historyLimited.statusCode, 200);
  const historyLimitedBody = historyLimited.json() as { versions: Array<{ versionId: string }> };
  assert.equal(historyLimitedBody.versions.length, 1);
  assert.equal(historyLimitedBody.versions[0]?.versionId, version2Id);

  // Graph traversal follows current-version links and respects the depth bound.
  const reachable = await get('/wiki/pages/read-deployment-guide/reachable?depth=2', TENANT_C);
  assert.equal(reachable.statusCode, 200);
  assert.deepEqual(reachable.json(), {
    pages: [
      { pageId: applied1Body.page.pageId, slug: 'read-deployment-guide', depth: 0 },
      { pageId: targetBody.page.pageId, slug: 'read-target', depth: 1 },
    ],
  });
  const reachableDefault = await get('/wiki/pages/read-deployment-guide/reachable', TENANT_C);
  assert.equal(reachableDefault.statusCode, 200);
  assert.deepEqual(reachableDefault.json(), reachable.json());
  const reachableZero = await get('/wiki/pages/read-deployment-guide/reachable?depth=0', TENANT_C);
  assert.equal(reachableZero.statusCode, 200);
  assert.deepEqual(reachableZero.json(), {
    pages: [{ pageId: applied1Body.page.pageId, slug: 'read-deployment-guide', depth: 0 }],
  });

  // Source list: summaries only and limit enforced.
  const sourceList = await get('/wiki/sources?limit=10', TENANT_C);
  assert.equal(sourceList.statusCode, 200);
  const sourceListBody = sourceList.json() as {
    sources: Array<{
      id: string;
      title: string;
      contentType: string;
      uri: string | null;
      contentDigest: string;
      createdAt: string;
    }>;
  };
  assert.equal(sourceListBody.sources.length, 2);
  assert.deepEqual(
    sourceListBody.sources.map((s) => s.id).sort(),
    [source1Id, source2Id].sort(),
  );
  for (const source of sourceListBody.sources) {
    assert.ok(!('content' in source), 'source list must not include bodies');
    assert.match(source.contentDigest, /^[0-9a-f]{64}$/);
    assert.ok(!Number.isNaN(Date.parse(source.createdAt)));
  }
  const limitedSources = await get('/wiki/sources?limit=1', TENANT_C);
  assert.equal(limitedSources.statusCode, 200);
  assert.equal((limitedSources.json() as { sources: unknown[] }).sources.length, 1);

  // Query produces a receipt; the receipt endpoint replays its ordered versions.
  const queried = await post('/wiki/query', TENANT_C, key('query-1'), {
    query: 'Blue-green rollout notes',
    limit: 5,
  });
  assert.equal(queried.statusCode, 200);
  const queriedBody = queried.json() as {
    receiptId: string | null;
    mode: string;
    degradedReason: string | null;
    citations: Array<{ versionId: string; slug: string; versionNumber: number }>;
  };
  const receiptId = queriedBody.receiptId;
  assert.ok(receiptId !== null);
  assert.ok(queriedBody.citations.some((c) => c.versionId === version2Id));

  const receipt = await get(`/wiki/receipts/${receiptId}`, TENANT_C);
  assert.equal(receipt.statusCode, 200);
  const receiptBody = receipt.json() as {
    id: string;
    query: string;
    mode: string;
    degradedReason: string | null;
    createdAt: string;
    hits: Array<{
      rank: number;
      versionId: string;
      slug: string;
      title: string;
      versionNumber: number;
      score: number;
      lexicalRank: number | null;
      semanticRank: number | null;
    }>;
  };
  assert.equal(receiptBody.id, receiptId);
  assert.equal(receiptBody.query, 'Blue-green rollout notes');
  assert.equal(receiptBody.mode, queriedBody.mode);
  assert.equal(receiptBody.degradedReason, queriedBody.degradedReason);
  assert.ok(!Number.isNaN(Date.parse(receiptBody.createdAt)));
  assert.deepEqual(
    receiptBody.hits.map((h) => h.versionId),
    queriedBody.citations.map((c) => c.versionId),
  );
  for (const hit of receiptBody.hits) {
    assert.ok(Number.isInteger(hit.rank) && hit.rank >= 1);
    assert.equal(typeof hit.score, 'number');
    assert.ok(hit.lexicalRank === null || typeof hit.lexicalRank === 'number');
    assert.equal(hit.semanticRank, null);
  }

  // Cross-tenant reads see only absence, indistinguishable from unknown ids.
  for (const path of [
    '/wiki/pages/read-deployment-guide',
    '/wiki/pages/read-deployment-guide/history',
    '/wiki/pages/read-deployment-guide/reachable',
    '/wiki/pages/read-target',
    `/wiki/versions/${version2Id}`,
    `/wiki/receipts/${receiptId}`,
  ]) {
    const cross = await get(path, TENANT_A);
    assert.equal(cross.statusCode, 404, path);
    assertErrorShape(cross.json(), 'not_found');
  }

  const ownMissing = await get('/wiki/pages/read-does-not-exist', TENANT_C);
  assert.equal(ownMissing.statusCode, 404);
  assertErrorShape(ownMissing.json(), 'not_found');
  const ownMissingHistory = await get('/wiki/pages/read-does-not-exist/history', TENANT_C);
  assert.equal(ownMissingHistory.statusCode, 404);
  assertErrorShape(ownMissingHistory.json(), 'not_found');
  const ownMissingReachable = await get('/wiki/pages/read-does-not-exist/reachable', TENANT_C);
  assert.equal(ownMissingReachable.statusCode, 404);
  assertErrorShape(ownMissingReachable.json(), 'not_found');
  const absentVersion = await get(`/wiki/versions/${ABSENT}`, TENANT_C);
  assert.equal(absentVersion.statusCode, 404);
  assertErrorShape(absentVersion.json(), 'not_found');
  const absentReceipt = await get(`/wiki/receipts/${ABSENT}`, TENANT_C);
  assert.equal(absentReceipt.statusCode, 404);
  assertErrorShape(absentReceipt.json(), 'not_found');

  const crossPages = await get('/wiki/pages?limit=500', TENANT_A);
  assert.equal(crossPages.statusCode, 200);
  const crossPageSlugs = (crossPages.json() as { pages: Array<{ slug: string }> }).pages.map((p) => p.slug);
  assert.ok(!crossPageSlugs.includes('read-deployment-guide'));
  assert.ok(!crossPageSlugs.includes('read-target'));

  const crossSources = await get('/wiki/sources?limit=500', TENANT_A);
  assert.equal(crossSources.statusCode, 200);
  const crossSourceIds = (crossSources.json() as { sources: Array<{ id: string }> }).sources.map((s) => s.id);
  assert.ok(!crossSourceIds.includes(source1Id));
  assert.ok(!crossSourceIds.includes(source2Id));

  // Input validation and auth use the same single error shape as writes.
  for (const path of [
    '/wiki/pages?limit=0',
    '/wiki/pages/Bad-Slug',
    '/wiki/pages/read-deployment-guide/history?limit=0',
    '/wiki/pages/read-deployment-guide/history?limit=501',
    '/wiki/pages/read-deployment-guide/reachable?depth=-1',
    '/wiki/pages/read-deployment-guide/reachable?depth=6',
    '/wiki/versions/not-a-uuid',
    '/wiki/receipts/not-a-uuid',
  ]) {
    const invalid = await get(path, TENANT_C);
    assert.equal(invalid.statusCode, 400, path);
    assertErrorShape(invalid.json(), 'invalid_request');
  }

  for (const path of [
    '/wiki/pages/read-deployment-guide',
    '/wiki/pages/read-deployment-guide/history',
    '/wiki/pages/read-deployment-guide/reachable',
  ]) {
    const unauthenticated = await get(path);
    assert.equal(unauthenticated.statusCode, 401, path);
    assertErrorShape(unauthenticated.json(), 'unauthenticated');
  }
});
