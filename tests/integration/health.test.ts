/**
 * Story 1.8 — health, readiness and metrics through the real HTTP surface.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) with migrations applied.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer, API_PREFIX } from '../../apps/api/src/server.ts';
import { registerOrganizationRoutes } from '../../apps/api/src/routes/organizations.ts';
import { checkLiveness, checkReadiness, pendingMigrations, expectedMigrations } from '../../apps/api/src/health.ts';
import { loadConfig, TRACEPARENT_HEADER, CORRELATION_HEADER, newTraceId, newSpanId } from '../../packages/shared/src/index.ts';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';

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

before(async () => {
  pool = new pg.Pool({ connectionString: APP_URL, max: 5 });
  app = await buildServer(loadConfig('api', env), {
    liveness: checkLiveness,
    readiness: () => checkReadiness({ pool }),
  });
  // Registered so the route-template label has a parameterised route to prove
  // itself against; without one, every path is 'unmatched' and the cardinality
  // assertion below would pass vacuously.
  registerOrganizationRoutes(app, pool);
  await app.ready();
});

after(async () => {
  await app.close();
  await pool.end();
});

// --- AC1: health and readiness ---------------------------------------------

test('AC1: liveness answers without touching any dependency', async () => {
  // The point of the separation: a liveness probe that checks the database
  // restarts every pod when the database blips, converting a recoverable
  // dependency outage into a total outage plus a cold-start stampede.
  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/health` });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body) as { status: string; uptimeSeconds: number };
  assert.equal(body.status, 'ok');
  assert.ok(body.uptimeSeconds >= 0);
});

test('AC1: readiness reports the state of each dependency by name', async () => {
  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/ready` });
  assert.equal(response.statusCode, 200);

  const body = JSON.parse(response.body) as { ready: boolean; dependencies: Array<{ name: string; state: string }> };
  assert.equal(body.ready, true);

  const names = body.dependencies.map((d) => d.name).sort();
  assert.deepEqual(names, ['migrations', 'postgres']);
  for (const dependency of body.dependencies) assert.equal(dependency.state, 'ok');
});

test('AC1: readiness FAILS while migrations are pending, and says which', async () => {
  // FR-265 names this case. During a rolling deploy new code can run against an
  // unmigrated database; serving from that instance produces errors that look
  // like application bugs. Failing readiness stalls the deploy visibly instead.
  const report = await checkReadiness({ pool, migrationsDir: '/repo/tests/fixtures/migrations-ahead/' });
  assert.equal(report.ready, false);

  const migrations = report.dependencies.find((d) => d.name === 'migrations');
  assert.equal(migrations?.state, 'unavailable');
  assert.match(migrations?.detail ?? '', /pending/);
  assert.match(migrations?.detail ?? '', /9999_not_applied/, 'an operator needs to know WHICH migration');
});

test('AC1: a failed readiness returns 503, not a 200 carrying ready:false', async () => {
  // A load balancer obeys the status code and nothing else.
  const failing = await buildServer(loadConfig('api', env), {
    liveness: checkLiveness,
    readiness: async () => ({ ready: false, dependencies: [{ name: 'postgres', state: 'unavailable' }] }),
  });
  await failing.ready();
  try {
    const response = await failing.inject({ method: 'GET', url: `${API_PREFIX}/ready` });
    assert.equal(response.statusCode, 503);
  } finally {
    await failing.close();
  }
});

test('AC1: readiness reports EVERY problem, not just the first', async () => {
  const brokenPool = new pg.Pool({ connectionString: 'postgres://nobody:nope@nowhere:5432/none', max: 1 });
  try {
    const report = await checkReadiness({ pool: brokenPool, ping: async () => Promise.reject(new Error('down')) });
    assert.equal(report.ready, false);
    const names = report.dependencies.map((d) => d.name).sort();
    assert.deepEqual(names, ['migrations', 'postgres', 'valkey'], 'an operator wants the whole picture');
  } finally {
    await brokenPool.end().catch(() => undefined);
  }
});

test('a readiness failure never leaks connection details', async () => {
  // The endpoint is unauthenticated, so a driver error would publish hostnames,
  // credentials and schema details to anyone who asks.
  const brokenPool = new pg.Pool({ connectionString: 'postgres://secretuser:hunter2@secrethost:5432/none', max: 1 });
  try {
    const report = await checkReadiness({ pool: brokenPool });
    const serialised = JSON.stringify(report);
    assert.ok(!serialised.includes('hunter2'));
    assert.ok(!serialised.includes('secrethost'));
    assert.ok(!serialised.includes('secretuser'));
  } finally {
    await brokenPool.end().catch(() => undefined);
  }
});

test('the migration check compares the SET, not the count', async () => {
  // A count comparison reports ready when one migration was applied and a
  // different one was added — the confusing case rather than the obvious one.
  const pending = await pendingMigrations(pool);
  assert.deepEqual(pending, [], 'the live database is fully migrated');

  const expected = await expectedMigrations();
  assert.ok(expected.length >= 8);
  assert.ok(expected.includes('0001_baseline'));
});

// --- AC2: correlation, metrics, trace --------------------------------------

test('AC2: a request continues an inbound trace and returns the header', async () => {
  const traceId = newTraceId();
  const response = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/health`,
    headers: { [TRACEPARENT_HEADER]: `00-${traceId}-${newSpanId()}-01` },
  });

  const outbound = response.headers[TRACEPARENT_HEADER] as string;
  assert.match(outbound, new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`), 'same trace, new span');
});

test('AC2: a request with no trace header still gets one', async () => {
  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/health` });
  assert.match(response.headers[TRACEPARENT_HEADER] as string, /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);
});

test('AC2: every response carries a correlation id alongside the trace', async () => {
  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/health` });
  assert.ok((response.headers[CORRELATION_HEADER] as string).length > 0);
  assert.ok((response.headers[TRACEPARENT_HEADER] as string).length > 0);
});

test('AC2: metrics are emitted in Prometheus exposition format', async () => {
  await app.inject({ method: 'GET', url: `${API_PREFIX}/health` });
  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/metrics` });

  assert.equal(response.statusCode, 200);
  assert.match(response.headers['content-type'] as string, /text\/plain/);
  assert.match(response.body, /wikern_http_requests_total/);
  assert.match(response.body, /wikern_http_request_duration_seconds_bucket/);
});

test('AC2: metrics label routes by TEMPLATE, never by resolved path', async () => {
  // A resolved path makes every identifier its own time series — unbounded
  // cardinality, and identifiers published to whatever scrapes this endpoint.
  const id = '018f3a1c-0000-7000-8000-00000000cc01';
  await app.inject({ method: 'GET', url: `${API_PREFIX}/organizations/${id}`, headers: { 'x-wikern-tenant-id': id } });

  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/metrics` });
  assert.ok(!response.body.includes(id), 'a resolved identifier must never appear as a label');
  assert.match(response.body, /route="\/api\/v1\/organizations\/:id"/);
});

test('AC2: the recorded duration INCLUDES the FR-212 timing floor', async () => {
  // Measured on onResponse rather than onSend. The other order reports the
  // unpadded latency, which would quietly contradict the guarantee the floor
  // exists to provide — and would make the padding look like free latency.
  const id = '018f3a1c-0000-7000-8000-00000000cc02';
  await app.inject({ method: 'GET', url: `${API_PREFIX}/organizations/${id}`, headers: { 'x-wikern-tenant-id': id } });

  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/metrics` });
  const line = response.body
    .split('\n')
    .find((l) => l.startsWith('wikern_http_request_duration_seconds_sum{route="/api/v1/organizations/:id"'));
  assert.ok(line, 'the route must have a duration series');

  const total = Number(line.split(' ').pop());
  assert.ok(total >= 0.05, `expected at least one 50ms floor to be included, got ${total}s`);
});

test('the status label is a CLASS, so 403 and 404 stay indistinguishable', async () => {
  const id = '018f3a1c-0000-7000-8000-00000000cc03';
  await app.inject({ method: 'GET', url: `${API_PREFIX}/organizations/${id}`, headers: { 'x-wikern-tenant-id': id } });
  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/metrics` });
  assert.match(response.body, /status="4xx"/);
  assert.ok(!response.body.includes('status="404"'), 'FR-212 must not be reopened through the metrics endpoint');
});

// --- NFR-17/NFR-18: security headers on every response ----------------------

test('security headers are present on a successful response', async () => {
  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/health` });
  assert.equal(response.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.equal(response.headers['x-frame-options'], 'DENY');
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.equal(response.headers['cache-control'], 'no-store');
});

test('security headers are present on an ERROR response too', async () => {
  // Applied in onSend, the one hook every response passes through — including
  // errors, 404s and unmatched routes. A route cannot opt out by forgetting.
  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/does-not-exist` });
  assert.equal(response.statusCode, 404);
  assert.equal(response.headers['x-content-type-options'], 'nosniff');
  assert.ok((response.headers['content-security-policy'] as string).length > 0);
});

test('HSTS is NOT sent outside production', async () => {
  // Pinning a developer browser to https for localhost is a memorable afternoon.
  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/health` });
  assert.equal(response.headers['strict-transport-security'], undefined);
});

test('HSTS IS sent in production', async () => {
  const prod = await buildServer(loadConfig('api', { ...env, NODE_ENV: 'production', ALLOW_HEADER_TENANT: 'false' }), {
    liveness: checkLiveness,
    readiness: async () => ({ ready: true, dependencies: [] }),
  });
  await prod.ready();
  try {
    const response = await prod.inject({ method: 'GET', url: `${API_PREFIX}/health` });
    assert.match(response.headers['strict-transport-security'] as string, /max-age=31536000/);
  } finally {
    await prod.close();
  }
});

test('the CSP permits nothing — an API loads no resources', async () => {
  const response = await app.inject({ method: 'GET', url: `${API_PREFIX}/health` });
  const csp = response.headers['content-security-policy'] as string;
  assert.match(csp, /default-src 'none'/);
  assert.ok(!csp.includes("'unsafe-inline'"), "an API has no reason to permit inline script");
  assert.ok(!csp.includes('*'), 'no wildcard sources');
});
