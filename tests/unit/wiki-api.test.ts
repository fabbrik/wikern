/**
 * HTTP wiki routes — contract registration and pre-database validation.
 *
 * These tests use Fastify injection with no live database connection: they
 * prove validation, auth-gate, idempotency-key enforcement, standard error
 * shape, and generated OpenAPI coverage without duplicating integration tests.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer, API_PREFIX } from '../../apps/api/src/server.ts';
import {
  listPagesEndpoint,
  listSourcesEndpoint,
  pageHistoryEndpoint,
  pageReachableEndpoint,
  readPageEndpoint,
  readReceiptEndpoint,
  readVersionEndpoint,
  registerWikiRoutes,
} from '../../apps/api/src/routes/wiki.ts';
import { TENANT_HEADER } from '../../apps/api/src/tenant-context.ts';
import { IDEMPOTENCY_HEADER } from '../../apps/api/src/idempotency.ts';
import { MemoryRateLimitStore, setRateLimitStore } from '../../apps/api/src/rate-limit.ts';
import { loadConfig } from '../../packages/shared/src/index.ts';

const TENANT = '018f3a1c-0000-7000-8000-0000000200aa';

const env = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL: 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern',
  VALKEY_URL: 'redis://valkey:6379',
  OBJECT_STORAGE_ENDPOINT: 'http://minio:9000',
  OBJECT_STORAGE_BUCKET: 'wikern-attachments',
  OBJECT_STORAGE_ACCESS_KEY_ID: 'wikern_dev',
  OBJECT_STORAGE_SECRET_ACCESS_KEY: 'wikern_dev_only',
  PORT: '3001',
  ALLOW_HEADER_TENANT: 'true',
};

const ENDPOINTS = [
  {
    path: '/wiki/sources',
    body: { title: 'Title', content: 'Body' },
  },
  {
    path: '/wiki/sources/018f3a1c-0000-7000-8000-000000020001/update',
    body: {},
  },
  {
    path: '/wiki/query',
    body: { query: 'deploy' },
  },
  {
    path: '/wiki/discoveries',
    body: { slug: 'note', title: 'Note', body: 'Body' },
  },
] as const;

let app: FastifyInstance;
let pool: pg.Pool;

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return { [TENANT_HEADER]: TENANT, [IDEMPOTENCY_HEADER]: 'test-key', ...extra };
}

async function post(
  path: string,
  payload: unknown,
  requestHeaders: Record<string, string> = headers(),
): Promise<Awaited<ReturnType<FastifyInstance['inject']>>> {
  return app.inject({
    method: 'POST',
    url: `${API_PREFIX}${path}`,
    headers: requestHeaders,
    payload: payload as Record<string, unknown>,
  });
}

async function get(
  path: string,
  requestHeaders: Record<string, string> = { [TENANT_HEADER]: TENANT },
): Promise<Awaited<ReturnType<FastifyInstance['inject']>>> {
  return app.inject({
    method: 'GET',
    url: `${API_PREFIX}${path}`,
    headers: requestHeaders,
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

before(async () => {
  setRateLimitStore(new MemoryRateLimitStore());
  // Never connected: every test stops before a database call.
  pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 1 });
  app = await buildServer(loadConfig('api', env));
  registerWikiRoutes(app, pool);
  await app.ready();
});

after(async () => {
  await app.close();
  await pool.end();
});

test('all four wiki loop routes are generated in the OpenAPI document', async () => {
  const res = await app.inject({ method: 'GET', url: `${API_PREFIX}/openapi.json` });
  assert.equal(res.statusCode, 200);
  const spec = res.json() as {
    paths: Record<string, Record<string, unknown>>;
  };

  for (const path of [
    '/wiki/sources',
    '/wiki/sources/{sourceId}/update',
    '/wiki/query',
    '/wiki/discoveries',
  ]) {
    assert.ok(spec.paths[path]?.post !== undefined, `missing POST ${path} in ${Object.keys(spec.paths).join(', ')}`);
  }

  const query = JSON.stringify(spec.paths['/wiki/query']);
  assert.match(query, /citations/);
  assert.match(query, /receiptId/);
  const update = JSON.stringify(spec.paths['/wiki/sources/{sourceId}/update']);
  assert.match(update, /versionId/);
  assert.match(update, /sourceId/);
});

test('validation failures use the single error shape and do not name fields', async () => {
  const cases: Array<{ path: string; body: unknown }> = [
    { path: '/wiki/sources', body: { title: '', content: 'body' } },
    {
      path: '/wiki/sources/not-a-uuid/update',
      body: {},
    },
    { path: '/wiki/query', body: { query: '' } },
    { path: '/wiki/discoveries', body: { slug: 'Bad Slug', title: 'T', body: 'Body' } },
  ];

  for (const item of cases) {
    const res = await post(item.path, item.body);
    assert.equal(
      res.statusCode,
      400,
      `${item.path} ${JSON.stringify(item.body)} should reject invalid input; got ${res.statusCode} ${res.body}`,
    );
    assertErrorShape(res.json(), 'invalid_request');
    assert.ok(!res.body.includes('uuid'));
  }
});

test('missing or invalid tenant credentials are rejected before the handler', async () => {
  const missing = await post('/wiki/query', { query: 'deploy' }, { [IDEMPOTENCY_HEADER]: 'k' });
  assert.equal(missing.statusCode, 401);
  assertErrorShape(missing.json(), 'unauthenticated');

  const malformed = await post('/wiki/query', { query: 'deploy' }, {
    [TENANT_HEADER]: 'not-a-uuid',
    [IDEMPOTENCY_HEADER]: 'k',
  });
  assert.equal(malformed.statusCode, 401);
  assertErrorShape(malformed.json(), 'unauthenticated');
});

test('every write/query endpoint requires an Idempotency-Key', async () => {
  for (const endpoint of ENDPOINTS) {
    const res = await post(endpoint.path, endpoint.body, { [TENANT_HEADER]: TENANT });
    assert.equal(res.statusCode, 400, endpoint.path);
    assertErrorShape(res.json(), 'idempotency_key_required');
  }
});

test('a malformed Idempotency-Key is rejected as invalid_request', async () => {
  const res = await post(
    '/wiki/query',
    { query: 'deploy' },
    { [TENANT_HEADER]: TENANT, [IDEMPOTENCY_HEADER]: 'x'.repeat(256) },
  );
  assert.equal(res.statusCode, 400);
  assertErrorShape(res.json(), 'invalid_request');
});

test('all seven wiki read/list routes are generated in the OpenAPI document', async () => {
  const res = await app.inject({ method: 'GET', url: `${API_PREFIX}/openapi.json` });
  assert.equal(res.statusCode, 200);
  const spec = res.json() as {
    paths: Record<string, Record<string, unknown>>;
  };

  for (const path of [
    '/wiki/pages',
    '/wiki/pages/{slug}',
    '/wiki/pages/{slug}/history',
    '/wiki/pages/{slug}/reachable',
    '/wiki/versions/{versionId}',
    '/wiki/sources',
    '/wiki/receipts/{receiptId}',
  ]) {
    assert.ok(spec.paths[path]?.get !== undefined, `missing GET ${path} in ${Object.keys(spec.paths).join(', ')}`);
  }

  const listPages = JSON.stringify(spec.paths['/wiki/pages']?.['get']);
  assert.match(listPages, /limit/);
  assert.match(listPages, /pages/);
  assert.match(listPages, /updatedAt/);

  const pageDetail = JSON.stringify(spec.paths['/wiki/pages/{slug}']?.['get']);
  assert.match(pageDetail, /sources/);
  assert.match(pageDetail, /links/);
  assert.match(pageDetail, /backlinks/);
  assert.match(pageDetail, /versionId/);

  const history = JSON.stringify(spec.paths['/wiki/pages/{slug}/history']?.['get']);
  assert.match(history, /limit/);
  assert.match(history, /versions/);
  assert.match(history, /contentDigest/);
  assert.match(history, /authorType/);

  const reachable = JSON.stringify(spec.paths['/wiki/pages/{slug}/reachable']?.['get']);
  assert.match(reachable, /depth/);
  assert.match(reachable, /pages/);
  assert.match(reachable, /pageId/);

  const version = JSON.stringify(spec.paths['/wiki/versions/{versionId}']?.['get']);
  assert.match(version, /versionNumber/);
  assert.match(version, /contentDigest/);

  const listSources = JSON.stringify(spec.paths['/wiki/sources']?.['get']);
  assert.match(listSources, /limit/);
  assert.match(listSources, /contentDigest/);
  const sourceOperation = spec.paths['/wiki/sources']?.['get'] as {
    responses: Record<string, { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> }>;
  };
  const sourceListProperties =
    sourceOperation.responses['200']?.content?.['application/json']?.schema?.properties?.['sources'] as
      | { items?: { properties?: Record<string, unknown> } }
      | undefined;
  assert.ok(sourceListProperties?.items?.properties !== undefined);
  assert.ok(
    !('content' in sourceListProperties.items.properties),
    'source list must not expose content bodies',
  );

  const receipt = JSON.stringify(spec.paths['/wiki/receipts/{receiptId}']?.['get']);
  assert.match(receipt, /degradedReason/);
  assert.match(receipt, /hits/);
  assert.match(receipt, /lexicalRank/);
});

test('read/list endpoints are naturally idempotent reads with the read rate bucket', () => {
  for (const endpoint of [
    listPagesEndpoint,
    readPageEndpoint,
    pageHistoryEndpoint,
    pageReachableEndpoint,
    readVersionEndpoint,
    listSourcesEndpoint,
    readReceiptEndpoint,
  ]) {
    assert.equal(endpoint.idempotency, 'natural', endpoint.path);
    assert.deepEqual(endpoint.rateLimit, { bucket: 'read', cost: 1 }, endpoint.path);
    assert.equal(endpoint.auditBehavior, 'none', endpoint.path);
  }
});

test('read/list validation failures use the single error shape', async () => {
  for (const path of [
    '/wiki/pages?limit=0',
    '/wiki/pages?limit=501',
    '/wiki/pages?limit=abc',
    '/wiki/sources?limit=0',
    '/wiki/pages/Bad-Slug',
    '/wiki/pages/Bad-Slug/history',
    '/wiki/pages/deploy-guide/history?limit=0',
    '/wiki/pages/deploy-guide/history?limit=501',
    '/wiki/pages/Bad-Slug/reachable',
    '/wiki/pages/deploy-guide/reachable?depth=-1',
    '/wiki/pages/deploy-guide/reachable?depth=6',
    '/wiki/pages/deploy-guide/reachable?depth=abc',
    '/wiki/versions/not-a-uuid',
    '/wiki/receipts/not-a-uuid',
  ]) {
    const res = await get(path);
    assert.equal(res.statusCode, 400, `${path} should reject invalid input; got ${res.statusCode} ${res.body}`);
    assertErrorShape(res.json(), 'invalid_request');
  }
});

test('read/list endpoints reject missing or invalid tenant credentials', async () => {
  const paths = [
    '/wiki/pages',
    '/wiki/pages/deploy-guide',
    '/wiki/pages/deploy-guide/history',
    '/wiki/pages/deploy-guide/reachable',
    '/wiki/versions/018f3a1c-0000-7000-8000-000000020001',
    '/wiki/sources',
    '/wiki/receipts/018f3a1c-0000-7000-8000-000000020002',
  ];
  for (const path of paths) {
    const missing = await get(path, {});
    assert.equal(missing.statusCode, 401, path);
    assertErrorShape(missing.json(), 'unauthenticated');

    const malformed = await get(path, { [TENANT_HEADER]: 'not-a-uuid' });
    assert.equal(malformed.statusCode, 401, path);
    assertErrorShape(malformed.json(), 'unauthenticated');
  }
});
