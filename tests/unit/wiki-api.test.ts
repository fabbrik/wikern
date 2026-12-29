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
import { registerWikiRoutes } from '../../apps/api/src/routes/wiki.ts';
import { TENANT_HEADER } from '../../apps/api/src/tenant-context.ts';
import { IDEMPOTENCY_HEADER } from '../../apps/api/src/idempotency.ts';
import { MemoryRateLimitStore, setRateLimitStore } from '../../apps/api/src/rate-limit.ts';
import { loadConfig } from '../../packages/shared/src/index.ts';

const TENANT = '018f3a1c-0000-7000-8000-0000000200aa';

const env = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL: 'postgres://waiqi_app:waiqi_dev_only@postgres:5432/waiqi',
  VALKEY_URL: 'redis://valkey:6379',
  OBJECT_STORAGE_ENDPOINT: 'http://minio:9000',
  OBJECT_STORAGE_BUCKET: 'waiqi-attachments',
  OBJECT_STORAGE_ACCESS_KEY_ID: 'waiqi_dev',
  OBJECT_STORAGE_SECRET_ACCESS_KEY: 'waiqi_dev_only',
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
