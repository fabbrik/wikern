/**
 * Story 1.6 — the endpoint contract, the single error shape, FR-212 uniformity.
 *
 * Uses Fastify's `inject()`: full request/response semantics with no listening
 * socket, so tests are fast and deterministic.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) with migrations applied.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer, NOT_FOUND_FLOOR_MS, API_PREFIX } from '../../apps/api/src/server.ts';
import { registerOrganizationRoutes } from '../../apps/api/src/routes/organizations.ts';
import { TENANT_HEADER } from '../../apps/api/src/tenant-context.ts';
import { IDEMPOTENCY_HEADER } from '../../apps/api/src/idempotency.ts';
import { Type } from '@sinclair/typebox';
import { registerEndpoint, defineEndpoint } from '../../apps/api/src/contract.ts';
import { expireIdempotencyKeys } from '../../packages/audit/src/index.ts';
import { CORRELATION_HEADER, loadConfig } from '../../packages/shared/src/index.ts';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';

const TENANT_A = '018f3a1c-0000-7000-8000-0000000007aa';
const TENANT_B = '018f3a1c-0000-7000-8000-0000000007bb';
const ABSENT = '018f3a1c-0000-7000-8000-000000007fff';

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

before(async () => {
  worker = new pg.Client({ connectionString: WORKER_URL });
  await worker.connect();
  await worker.query('DELETE FROM organizations WHERE tenant_id = ANY($1::uuid[]);', [[TENANT_A, TENANT_B]]);
  await worker.query(
    `INSERT INTO organizations (id, tenant_id, name) VALUES ($1,$1,'Tenant A'), ($2,$2,'Tenant B');`,
    [TENANT_A, TENANT_B],
  );

  pool = new pg.Pool({ connectionString: APP_URL, max: 5 });
  app = await buildServer(loadConfig('api', env));
  registerOrganizationRoutes(app, pool);
  await app.ready();
});

after(async () => {
  await worker.query('DELETE FROM organizations WHERE tenant_id = ANY($1::uuid[]);', [[TENANT_A, TENANT_B]]);
  await app.close();
  await pool.end();
  await worker.end();
});

// --- AC1: versioned surface, generated spec --------------------------------

test('AC1: the surface is versioned under /api/v1', async () => {
  const res = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_A}`,
    headers: { [TENANT_HEADER]: TENANT_A },
  });
  assert.equal(res.statusCode, 200);
  // An unversioned path must not resolve.
  const unversioned = await app.inject({ method: 'GET', url: `/organizations/${TENANT_A}` });
  assert.equal(unversioned.statusCode, 404);
});

test('AC1: OpenAPI is GENERATED from the route schemas, not hand-maintained', async () => {
  const res = await app.inject({ method: 'GET', url: `${API_PREFIX}/openapi.json` });
  assert.equal(res.statusCode, 200);
  const spec = res.json() as { openapi: string; paths: Record<string, unknown> };
  assert.match(spec.openapi, /^3\./);

  // Paths are relative to the declared server base (`/api/v1`), which is correct
  // OpenAPI: the prefix lives in `servers`, not repeated in every path key.
  assert.deepEqual(
    (spec as unknown as { servers: Array<{ url: string }> }).servers.map((s) => s.url),
    [API_PREFIX],
  );
  const path = spec.paths['/organizations/{id}'];
  assert.ok(path !== undefined, `route missing from the generated document; got ${Object.keys(spec.paths).join(', ')}`);
  // The spec carries the implementation's ACTUAL response shape — which is what
  // makes drift between spec and code impossible rather than merely discouraged.
  const serialised = JSON.stringify(path);
  assert.match(serialised, /createdAt/);
  assert.match(serialised, /name/);
});

// --- AC2: one error shape --------------------------------------------------

function assertErrorShape(body: unknown): asserts body is { code: string; correlationId: string; retryable: boolean } {
  assert.ok(typeof body === 'object' && body !== null);
  const b = body as Record<string, unknown>;
  assert.deepEqual(Object.keys(b).sort(), ['code', 'correlationId', 'retryable']);
  assert.equal(typeof b['code'], 'string');
  assert.equal(typeof b['correlationId'], 'string');
  assert.equal(typeof b['retryable'], 'boolean');
}

test('AC2: a not-found uses the single error shape and nothing else', async () => {
  const res = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${ABSENT}`,
    headers: { [TENANT_HEADER]: TENANT_A },
  });
  assert.equal(res.statusCode, 404);
  assertErrorShape(res.json());
});

test('AC2: a VALIDATION failure uses the same shape and does not name the field', async () => {
  const res = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/not-a-uuid`,
    headers: { [TENANT_HEADER]: TENANT_A },
  });
  assert.equal(res.statusCode, 400);
  assertErrorShape(res.json());
  const body = res.json() as { code: string };
  assert.equal(body.code, 'invalid_request');
  // Naming the offending field tells a prober more than a generic code does.
  assert.ok(!res.body.includes('uuid'), 'the response must not describe the validation failure');
  assert.ok(!res.body.includes('params'), 'the response must not describe the validation failure');
});

test('AC2: an unauthenticated request uses the same shape', async () => {
  const res = await app.inject({ method: 'GET', url: `${API_PREFIX}/organizations/${TENANT_A}` });
  assert.equal(res.statusCode, 401);
  assertErrorShape(res.json());
});

test('AC2: no response body ever contains a stack trace or SQL', async () => {
  for (const url of [
    `${API_PREFIX}/organizations/${ABSENT}`,
    `${API_PREFIX}/organizations/not-a-uuid`,
    `${API_PREFIX}/nope`,
  ]) {
    const res = await app.inject({ method: 'GET', url, headers: { [TENANT_HEADER]: TENANT_A } });
    for (const leak of ['    at ', 'SELECT', 'pg', 'node_modules']) {
      assert.ok(!res.body.includes(leak), `"${leak}" leaked in the body of ${url}`);
    }
  }
});

// --- AC2 / FR-212: absent and forbidden are indistinguishable --------------

test('FR-212: another tenant\'s resource returns the SAME body as an absent one', async () => {
  const forbidden = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_B}`, // exists, belongs to another tenant
    headers: { [TENANT_HEADER]: TENANT_A },
  });
  const absent = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${ABSENT}`, // does not exist at all
    headers: { [TENANT_HEADER]: TENANT_A },
  });

  assert.equal(forbidden.statusCode, absent.statusCode);
  const f = forbidden.json() as Record<string, unknown>;
  const a = absent.json() as Record<string, unknown>;
  assert.equal(f['code'], a['code']);
  assert.equal(f['retryable'], a['retryable']);
  // Only the correlation id differs, and it is per-request rather than
  // per-resource, so it carries no information about what exists.
  assert.notEqual(f['correlationId'], a['correlationId']);
});

test('FR-212: the TIMING of forbidden and absent is indistinguishable', async () => {
  // A single measurement of a timing channel proves nothing. Sample both paths
  // repeatedly and compare medians — an unpadded implementation shows a
  // consistent gap because one path short-circuits and the other queries.
  const sample = async (id: string): Promise<number> => {
    const t0 = performance.now();
    await app.inject({
      method: 'GET',
      url: `${API_PREFIX}/organizations/${id}`,
      headers: { [TENANT_HEADER]: TENANT_A },
    });
    return performance.now() - t0;
  };
  const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

  const forbidden: number[] = [];
  const absent: number[] = [];
  for (let i = 0; i < 15; i += 1) {
    forbidden.push(await sample(TENANT_B));
    absent.push(await sample(ABSENT));
  }

  const mf = median(forbidden);
  const ma = median(absent);
  assert.ok(mf >= NOT_FOUND_FLOOR_MS - 5, `forbidden median ${mf.toFixed(1)}ms is below the floor`);
  assert.ok(ma >= NOT_FOUND_FLOOR_MS - 5, `absent median ${ma.toFixed(1)}ms is below the floor`);
  // With both padded to the same floor, the gap collapses.
  assert.ok(
    Math.abs(mf - ma) < 15,
    `timing gap of ${Math.abs(mf - ma).toFixed(1)}ms between forbidden and absent is a side channel`,
  );
});

test('a SUCCESSFUL response is not padded — the floor must not cost NFR-3 budget', async () => {
  const t0 = performance.now();
  const res = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_A}`,
    headers: { [TENANT_HEADER]: TENANT_A },
  });
  const elapsed = performance.now() - t0;
  assert.equal(res.statusCode, 200);
  assert.ok(elapsed < NOT_FOUND_FLOOR_MS, `a success took ${elapsed.toFixed(1)}ms — the floor is being applied to success`);
});

// --- AC3: correlation ------------------------------------------------------

test('AC3: a correlation id is generated when absent and returned in the header', async () => {
  const res = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_A}`,
    headers: { [TENANT_HEADER]: TENANT_A },
  });
  const header = res.headers[CORRELATION_HEADER];
  assert.ok(typeof header === 'string' && header.length > 0);
});

test('AC3: a well-formed inbound correlation id is PROPAGATED', async () => {
  const inbound = '018f3a1c-0000-7000-8000-0000000007cc';
  const res = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${ABSENT}`,
    headers: { [TENANT_HEADER]: TENANT_A, [CORRELATION_HEADER]: inbound },
  });
  assert.equal(res.headers[CORRELATION_HEADER], inbound);
  assert.equal((res.json() as { correlationId: string }).correlationId, inbound);
});

test('AC3: a MALFORMED inbound correlation id is discarded, not sanitised', async () => {
  // An unvalidated value lands in every log line for the request: log injection,
  // and a way to make searches collide with an attacker-chosen value.
  const hostile = 'not-a-uuid\n[FAKE] injected log line';
  const res = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${ABSENT}`,
    headers: { [TENANT_HEADER]: TENANT_A, [CORRELATION_HEADER]: hostile },
  });
  const returned = res.headers[CORRELATION_HEADER];
  assert.notEqual(returned, hostile);
  assert.match(String(returned), /^[0-9a-f-]{36}$/);
});

// --- AC2: idempotency ------------------------------------------------------

const NEW_TENANT = '018f3a1c-0000-7000-8000-0000000007dd';

test('AC2: a key-required endpoint REFUSES a request without a key', async () => {
  const res = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/organizations`,
    headers: { [TENANT_HEADER]: NEW_TENANT },
    payload: { name: 'No Key' },
  });
  assert.equal(res.statusCode, 400);
  assert.equal((res.json() as { code: string }).code, 'idempotency_key_required');
});

test('AC2: a REPLAYED key returns the original response without repeating the effect', async () => {
  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [NEW_TENANT]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [NEW_TENANT]);

  const send = async (): Promise<{ status: number; body: string }> => {
    const r = await app.inject({
      method: 'POST',
      url: `${API_PREFIX}/organizations`,
      headers: { [TENANT_HEADER]: NEW_TENANT, [IDEMPOTENCY_HEADER]: 'retry-me' },
      payload: { name: 'Idempotent Org' },
    });
    return { status: r.statusCode, body: r.body };
  };

  const first = await send();
  const second = await send();

  assert.equal(first.status, 201);
  assert.equal(second.status, 201, 'a replay must return the ORIGINAL status');
  assert.equal(second.body, first.body, 'a replay must return the ORIGINAL body');

  // The effect happened exactly once.
  const rows = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM organizations WHERE tenant_id = $1;',
    [NEW_TENANT],
  );
  assert.equal(rows.rows[0]?.n, 1, 'the create must not have happened twice');

  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [NEW_TENANT]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [NEW_TENANT]);
});

test('AC2: CONCURRENT requests with the same key execute the effect once and replay', async () => {
  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [NEW_TENANT]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [NEW_TENANT]);

  const send = (name: string): Promise<{ status: number; body: string }> =>
    app
      .inject({
        method: 'POST',
        url: `${API_PREFIX}/organizations`,
        headers: { [TENANT_HEADER]: NEW_TENANT, [IDEMPOTENCY_HEADER]: 'concurrent-same' },
        payload: { name },
      })
      .then((r) => ({ status: r.statusCode, body: r.body }));

  const [first, second] = await Promise.all([send('Concurrent Org'), send('Concurrent Org')]);

  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(second.body, first.body, 'the waiter must replay the winner response');
  assert.equal(JSON.parse(first.body).name, 'Concurrent Org');

  const orgs = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM organizations WHERE tenant_id = $1;',
    [NEW_TENANT],
  );
  assert.equal(orgs.rows[0]?.n, 1, 'the effect must run once under concurrency');
  const keys = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM idempotency_key WHERE tenant_id = $1;',
    [NEW_TENANT],
  );
  assert.equal(keys.rows[0]?.n, 1);

  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [NEW_TENANT]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [NEW_TENANT]);
});

test('AC2: CONCURRENT requests with the same key and different content reject one without effect', async () => {
  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [NEW_TENANT]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [NEW_TENANT]);

  const send = (name: string): Promise<{ status: number; body: string }> =>
    app
      .inject({
        method: 'POST',
        url: `${API_PREFIX}/organizations`,
        headers: { [TENANT_HEADER]: NEW_TENANT, [IDEMPOTENCY_HEADER]: 'concurrent-diff' },
        payload: { name },
      })
      .then((r) => ({ status: r.statusCode, body: r.body }));

  const responses = await Promise.all([send('First Name'), send('Second Name')]);
  const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
  assert.deepEqual(statuses, [201, 409]);
  const conflict = responses.find((r) => r.status === 409);
  assert.equal((JSON.parse(conflict?.body ?? '{}') as { code?: string }).code, 'idempotency_key_reuse');

  const orgs = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM organizations WHERE tenant_id = $1;',
    [NEW_TENANT],
  );
  assert.equal(orgs.rows[0]?.n, 1, 'only the winning effect is stored');

  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [NEW_TENANT]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [NEW_TENANT]);
});

test('AC2: the same key with DIFFERENT content is rejected, not replayed', async () => {
  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [NEW_TENANT]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [NEW_TENANT]);

  const first = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/organizations`,
    headers: { [TENANT_HEADER]: NEW_TENANT, [IDEMPOTENCY_HEADER]: 'same-key' },
    payload: { name: 'Original' },
  });
  assert.equal(first.statusCode, 201);

  const conflicting = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/organizations`,
    headers: { [TENANT_HEADER]: NEW_TENANT, [IDEMPOTENCY_HEADER]: 'same-key' },
    payload: { name: 'Different' },
  });
  // Replaying the original would answer a question that was not asked.
  assert.equal(conflicting.statusCode, 409);
  assert.equal((conflicting.json() as { code: string }).code, 'idempotency_key_reuse');

  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [NEW_TENANT]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [NEW_TENANT]);
});

test('AC2: idempotency keys do NOT cross tenants', async () => {
  // A globally-scoped key would serve one tenant a response belonging to another
  // — a cross-tenant leak through a header nobody treats as security-relevant.
  const other = '018f3a1c-0000-7000-8000-0000000007ee';
  for (const t of [NEW_TENANT, other]) {
    await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [t]);
    await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [t]);
  }

  const shared = 'shared-key';
  const a = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/organizations`,
    headers: { [TENANT_HEADER]: NEW_TENANT, [IDEMPOTENCY_HEADER]: shared },
    payload: { name: 'Tenant One' },
  });
  const b = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/organizations`,
    headers: { [TENANT_HEADER]: other, [IDEMPOTENCY_HEADER]: shared },
    payload: { name: 'Tenant Two' },
  });

  assert.equal(a.statusCode, 201);
  assert.equal(b.statusCode, 201, "the second tenant's identical key must not collide");
  assert.notEqual(b.body, a.body, 'each tenant must get its OWN response');
  assert.match(b.body, /Tenant Two/);

  for (const t of [NEW_TENANT, other]) {
    await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [t]);
    await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [t]);
  }
});

// --- AC4: read latency -----------------------------------------------------

test('AC4: p95 read latency is within the NFR-3 MVP target', async () => {
  // NFR-3's 500 ms is [ASSUMPTION] pending OQ-1. The check is built now and the
  // threshold treated as provisional, rather than skipped until the number is
  // ratified.
  const samples: number[] = [];
  for (let i = 0; i < 50; i += 1) {
    const t0 = performance.now();
    const res = await app.inject({
      method: 'GET',
      url: `${API_PREFIX}/organizations/${TENANT_A}`,
      headers: { [TENANT_HEADER]: TENANT_A },
    });
    samples.push(performance.now() - t0);
    assert.equal(res.statusCode, 200);
  }
  samples.sort((a, b) => a - b);
  const p95 = samples[Math.floor(samples.length * 0.95)]!;
  assert.ok(p95 < 500, `p95 read latency ${p95.toFixed(1)}ms exceeds the NFR-3 MVP target of 500ms`);
});

// --- regressions from the Story 1.6 review ---------------------------------

test('REGRESSION: the idempotency key is stored in the SAME transaction as the effect', async () => {
  // Storing it afterwards left a window where a crash committed the effect with
  // no key, so the client's retry created a SECOND organization.
  const t = '018f3a1c-0000-7000-8000-000000009bbb';
  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [t]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [t]);

  const res = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/organizations`,
    headers: { [TENANT_HEADER]: t, [IDEMPOTENCY_HEADER]: 'atomic' },
    payload: { name: 'Atomic' },
  });
  assert.equal(res.statusCode, 201);

  // Both must be present, having committed together.
  const orgs = await worker.query<{ n: number }>('SELECT count(*)::int AS n FROM organizations WHERE tenant_id = $1;', [t]);
  const keys = await worker.query<{ n: number }>('SELECT count(*)::int AS n FROM idempotency_key WHERE tenant_id = $1;', [t]);
  assert.equal(orgs.rows[0]?.n, 1);
  assert.equal(keys.rows[0]?.n, 1, 'the key must commit with the effect, not after it');

  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [t]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [t]);
});

test('REGRESSION: a rolled-back create leaves NO idempotency key', async () => {
  // The other half of the same guarantee: a key without an effect would make the
  // client believe a create succeeded when it did not.
  const t = '018f3a1c-0000-7000-8000-000000009ccc';
  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [t]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [t]);
  // Pre-create the org so the INSERT violates the primary key and the whole
  // unit of work rolls back.
  await worker.query(`INSERT INTO organizations (id, tenant_id, name) VALUES ($1,$1,'Existing');`, [t]);

  const res = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/organizations`,
    headers: { [TENANT_HEADER]: t, [IDEMPOTENCY_HEADER]: 'doomed' },
    payload: { name: 'Doomed' },
  });
  assert.ok(res.statusCode >= 400, `expected failure, got ${res.statusCode}`);

  const keys = await worker.query<{ n: number }>('SELECT count(*)::int AS n FROM idempotency_key WHERE tenant_id = $1;', [t]);
  assert.equal(keys.rows[0]?.n, 0, 'a failed create must not leave a key claiming it succeeded');

  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [t]);
});

test('REGRESSION: the timing floor applies to ANY 404, not only replyNotFound', async () => {
  // Padding used to depend on a flag set by a helper; a route returning 404
  // directly skipped the floor and silently reopened the side channel.
  const naive = await buildServer(loadConfig('api', env));
  registerEndpoint(
    naive,
    API_PREFIX,
    defineEndpoint({
      method: 'GET',
      path: '/naive-404',
      summary: 'returns 404 without the helper',
      auth: 'public',
      authorization: 'none',
      response: { 404: Type.Object({ code: Type.String(), correlationId: Type.String(), retryable: Type.Boolean() }) },
      errors: ['not_found'],
      idempotency: 'natural',
      rateLimit: { bucket: 'read', cost: 1 },
      auditBehavior: 'none',
    }),
    async (request, reply) =>
      reply.code(404).send({ code: 'not_found', correlationId: request.correlationId, retryable: false }),
  );
  await naive.ready();
  try {
    const t0 = performance.now();
    const res = await naive.inject({ method: 'GET', url: `${API_PREFIX}/naive-404` });
    const elapsed = performance.now() - t0;
    assert.equal(res.statusCode, 404);
    assert.ok(
      elapsed >= NOT_FOUND_FLOOR_MS - 5,
      `a 404 bypassing the helper took ${elapsed.toFixed(1)}ms — the floor must key on status, not a flag`,
    );
  } finally {
    await naive.close();
  }
});

test('REGRESSION: expired idempotency keys are actually deleted', async () => {
  // The migration claimed keys expire; nothing expired them.
  const t = '018f3a1c-0000-7000-8000-000000009ddd';
  await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [t]);
  await worker.query(
    `INSERT INTO idempotency_key (tenant_id, key, method, path, request_hash, status_code, response_body, created_at)
     VALUES ($1, 'old', 'POST', '/x', 'h', 201, '{}'::jsonb, now() - interval '48 hours');`,
    [t],
  );
  const removed = await expireIdempotencyKeys(worker, 24);
  assert.ok(removed >= 1, 'the expired key must be deleted');
  const left = await worker.query<{ n: number }>('SELECT count(*)::int AS n FROM idempotency_key WHERE tenant_id = $1;', [t]);
  assert.equal(left.rows[0]?.n, 0);
});

// --- the tenant stand-in is gated ------------------------------------------

test('the header tenant stand-in is REFUSED when not explicitly enabled', async () => {
  const guarded = await buildServer(loadConfig('api', { ...env, ALLOW_HEADER_TENANT: 'false' }));
  registerOrganizationRoutes(guarded, pool);
  await guarded.ready();
  try {
    const res = await guarded.inject({
      method: 'GET',
      url: `${API_PREFIX}/organizations/${TENANT_A}`,
      headers: { [TENANT_HEADER]: TENANT_A },
    });
    assert.equal(res.statusCode, 401, 'the stand-in must not work unless deliberately enabled');
  } finally {
    await guarded.close();
  }
});
