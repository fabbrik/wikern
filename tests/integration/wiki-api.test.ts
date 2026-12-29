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

const APP_URL = 'postgres://waiqi_app:waiqi_dev_only@postgres:5432/waiqi';
const WORKER_URL = 'postgres://waiqi_worker:waiqi_dev_only@postgres:5432/waiqi';

const TENANT_A = '018f3a1c-0000-7000-8000-0000000013aa';
const TENANT_B = '018f3a1c-0000-7000-8000-0000000013bb';
const ABSENT = '018f3a1c-0000-7000-8000-0000000013ff';

const env = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL: APP_URL,
  VALKEY_URL: 'redis://valkey:6379',
  OBJECT_STORAGE_ENDPOINT: 'http://minio:9000',
  OBJECT_STORAGE_BUCKET: 'waiqi-attachments',
  OBJECT_STORAGE_ACCESS_KEY_ID: 'waiqi_dev',
  OBJECT_STORAGE_SECRET_ACCESS_KEY: 'waiqi_dev_only',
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
  for (const tenant of [TENANT_A, TENANT_B]) {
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
    `INSERT INTO organizations (id, tenant_id, name) VALUES ($1, $1, 'HTTP A'), ($2, $2, 'HTTP B');`,
    [TENANT_A, TENANT_B],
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
