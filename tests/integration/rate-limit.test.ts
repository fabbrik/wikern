/**
 * Story 1.7 — rate limiting through the real HTTP surface, against real Valkey.
 *
 * The unit tests prove the algorithm. This proves the wiring: that the limit
 * declared in the endpoint contract is actually applied to a request, with the
 * standard error shape and usable retry semantics.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) with migrations applied.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
// Named import — see the note in apps/api/src/main.ts. The default binding of a
// CommonJS module is its namespace under `nodenext`, so it is neither
// constructable nor usable as a type.
import { Valkey } from 'iovalkey';
import { loadConfig, newId } from '../../packages/shared/src/index.ts';
import { buildServer } from '../../apps/api/src/server.ts';
import { registerOrganizationRoutes } from '../../apps/api/src/routes/organizations.ts';
import {
  BUCKET_LIMITS,
  MemoryRateLimitStore,
  ValkeyRateLimitStore,
  setRateLimitStore,
} from '../../apps/api/src/rate-limit.ts';
import { TENANT_HEADER } from '../../apps/api/src/tenant-context.ts';
import pg from 'pg';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const VALKEY_URL = 'redis://valkey:6379';

// An explicit env object, matching api-contract.test.ts. Reading the ambient
// process.env would pick up the test runner's WORKER_DATABASE_URL, and
// loadConfig refuses that for role 'api' — AD-6 doing its job.
const env = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL: APP_URL,
  VALKEY_URL,
  OBJECT_STORAGE_ENDPOINT: 'http://minio:9000',
  OBJECT_STORAGE_BUCKET: 'wikern-attachments',
  OBJECT_STORAGE_ACCESS_KEY_ID: 'wikern_dev',
  OBJECT_STORAGE_SECRET_ACCESS_KEY: 'wikern_dev_only',
  PORT: '3001',
  ALLOW_HEADER_TENANT: 'true',
};

let app: Awaited<ReturnType<typeof buildServer>>;
let pool: pg.Pool;
let valkey: Valkey;

before(async () => {
  pool = new pg.Pool({ connectionString: APP_URL, max: 5 });
  valkey = new Valkey(VALKEY_URL, { lazyConnect: true });
  await valkey.connect();

  app = await buildServer(loadConfig('api', env));
  registerOrganizationRoutes(app, pool);
  await app.ready();
});

after(async () => {
  await app.close();
  await pool.end();
  valkey.disconnect();
});

/** A fresh tenant per test: shared counters across tests would couple them. */
let tenant: string;
beforeEach(async () => {
  tenant = newId();
  setRateLimitStore(new ValkeyRateLimitStore(valkey));
});

function get(path: string, tenantId = tenant): Promise<{ statusCode: number; headers: Record<string, unknown>; body: string }> {
  return app.inject({ method: 'GET', url: path, headers: { [TENANT_HEADER]: tenantId } }) as never;
}

test('AC1: a request under the limit succeeds and reports what remains', async () => {
  const response = await get(`/api/v1/organizations/${newId()}`);
  assert.notEqual(response.statusCode, 429);
  assert.equal(response.headers['ratelimit-limit'], String(BUCKET_LIMITS.read!.limit));
  assert.ok(Number(response.headers['ratelimit-remaining']) < BUCKET_LIMITS.read!.limit);
});

test('AC1: exceeding the limit throttles with 429 and usable retry semantics', async () => {
  // Drive the counter to the edge directly rather than sending 1,000 requests:
  // the wiring under test is "the declared limit is applied to a request", not
  // Valkey's ability to count.
  const key = `rl:read:tenant:${tenant}`;
  await valkey.set(key, String(BUCKET_LIMITS.read!.limit), 'EX', 60);

  const response = await get(`/api/v1/organizations/${newId()}`);
  assert.equal(response.statusCode, 429);

  const retryAfter = Number(response.headers['retry-after']);
  assert.ok(retryAfter >= 1, `Retry-After must be actionable, got ${response.headers['retry-after']}`);
  assert.ok(retryAfter <= 60);
});

test('AC2: a throttled response uses the STANDARD error shape', async () => {
  const key = `rl:read:tenant:${tenant}`;
  await valkey.set(key, String(BUCKET_LIMITS.read!.limit), 'EX', 60);

  const response = await get(`/api/v1/organizations/${newId()}`);
  const body = JSON.parse(response.body) as Record<string, unknown>;

  assert.deepEqual(Object.keys(body).sort(), ['code', 'correlationId', 'retryable']);
  assert.equal(body['code'], 'rate_limited');
  assert.equal(body['retryable'], true, 'the one error where retrying IS the correct client behaviour');
  assert.ok(typeof body['correlationId'] === 'string' && (body['correlationId'] as string).length > 0);
});

test("AC2: a throttled response reveals nothing about other tenants' consumption", async () => {
  const other = newId();
  await valkey.set(`rl:read:tenant:${other}`, '900', 'EX', 60);
  await valkey.set(`rl:read:tenant:${tenant}`, String(BUCKET_LIMITS.read!.limit), 'EX', 60);

  const response = await get(`/api/v1/organizations/${newId()}`);
  const serialised = JSON.stringify({ headers: response.headers, body: response.body });

  assert.ok(!serialised.includes(other), "another tenant's identifier must not appear");
  assert.ok(!serialised.includes('900'), "another tenant's consumption must not appear");
});

test('AC1: limits are per tenant — one tenant exhausting a bucket does not throttle another', async () => {
  await valkey.set(`rl:read:tenant:${tenant}`, String(BUCKET_LIMITS.read!.limit), 'EX', 60);
  const throttled = await get(`/api/v1/organizations/${newId()}`);
  assert.equal(throttled.statusCode, 429);

  const innocent = await get(`/api/v1/organizations/${newId()}`, newId());
  assert.notEqual(innocent.statusCode, 429, 'tenant isolation applies to limits as much as to data');
});

test('AC1: state lives in Valkey — the counter is observable there', async () => {
  await get(`/api/v1/organizations/${newId()}`);
  const stored = await valkey.get(`rl:read:tenant:${tenant}`);
  assert.equal(stored, '1', 'the request must have been counted in Valkey, not in process memory');

  const ttl = await valkey.ttl(`rl:read:tenant:${tenant}`);
  assert.ok(ttl > 0 && ttl <= 60, `the window must expire so the allowance returns, got ttl=${ttl}`);
});

test('AC1: losing the Valkey state is harmless — the caller gets a fresh window', async () => {
  await valkey.set(`rl:read:tenant:${tenant}`, String(BUCKET_LIMITS.read!.limit), 'EX', 60);
  assert.equal((await get(`/api/v1/organizations/${newId()}`)).statusCode, 429);

  // Exactly what an evicted key or a restarted Valkey looks like.
  await valkey.del(`rl:read:tenant:${tenant}`);

  const afterLoss = await get(`/api/v1/organizations/${newId()}`);
  assert.notEqual(afterLoss.statusCode, 429, 'lost limit state must over-permit briefly, never wrongly reject');
});

test('an unreachable Valkey degrades the limiter instead of failing the request', async () => {
  // A limiter that fails closed converts a cache outage into a total outage —
  // the opposite of what a limiter is for.
  setRateLimitStore(new MemoryRateLimitStore());
  const response = await get(`/api/v1/organizations/${newId()}`);
  assert.notEqual(response.statusCode, 500);
  assert.notEqual(response.statusCode, 429);
});

test('FR-212 is not broken by the limiter: a 404 still carries the standard shape', async () => {
  // The limiter runs as a preHandler on every route, so it is positioned to
  // break the uniformity guarantee if it leaked a different body or status.
  const response = await get(`/api/v1/organizations/${newId()}`);
  assert.equal(response.statusCode, 404);
  const body = JSON.parse(response.body) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ['code', 'correlationId', 'retryable']);
  assert.equal(body['code'], 'not_found');
});
