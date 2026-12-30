/**
 * Story 1.9 — usage metering (FR-156).
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) with migrations applied.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant, newId, audit } from '../../packages/shared/src/index.ts';
import {
  USAGE_METRICS,
  UsageError,
  isGauge,
  measureStorage,
  meterStorageOnce,
  periodFor,
  recordUsage,
  usageForPeriod,
} from '../../packages/billing/src/index.ts';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';

let app: pg.Client;
let worker: pg.Client;
let tenant: string;
let other: string;

const DAY = 86_400_000;
const today = new Date();
const yesterday = new Date(Date.now() - DAY);

before(async () => {
  app = new pg.Client({ connectionString: APP_URL });
  worker = new pg.Client({ connectionString: WORKER_URL });
  await app.connect();
  await worker.connect();
});

after(async () => {
  await app.end();
  await worker.end();
});

/** Fresh tenants per test — shared counters would couple tests to each other. */
beforeEach(async () => {
  tenant = newId();
  other = newId();
  for (const t of [tenant, other]) {
    await worker.query(`INSERT INTO organizations (id, tenant_id, name) VALUES ($1,$1,'t');`, [t]);
  }
});

// --- AC1: the interface accepts every metric --------------------------------

test('AC1: the interface accepts all five metrics FR-156 names', async () => {
  // Queries and retrievals do not exist until Epics 5 and 6. The interface
  // accepts them now so Stories 5.5 and 7.4 add a call, not a schema.
  await withTenant(app, tenant, async (uow) => {
    for (const metric of USAGE_METRICS) await recordUsage(uow, { metric, quantity: 7 });
  });

  const totals = await usageForPeriod(worker, tenant, yesterday, today);
  assert.equal(totals.length, USAGE_METRICS.length);
  for (const total of totals) assert.equal(total.quantity, 7);
});

test('AC1: counters ACCUMULATE within a period', async () => {
  await withTenant(app, tenant, async (uow) => {
    await recordUsage(uow, { metric: 'queries', quantity: 3 });
    await recordUsage(uow, { metric: 'queries', quantity: 4 });
    await recordUsage(uow, { metric: 'tokens_input', quantity: 1000 });
  });

  const totals = await usageForPeriod(worker, tenant, yesterday, today);
  assert.equal(totals.find((t) => t.metric === 'queries')?.quantity, 7);
  assert.equal(totals.find((t) => t.metric === 'tokens_input')?.quantity, 1000);
});

test('AC1: the storage GAUGE is replaced, never accumulated', async () => {
  // Accumulating a gauge is the classic metering bug: successive readings add
  // up to a number that grows without bound and means nothing — and it reaches
  // an invoice before anyone checks it.
  await withTenant(app, tenant, async (uow) => {
    await recordUsage(uow, { metric: 'storage_bytes', quantity: 1000 });
    await recordUsage(uow, { metric: 'storage_bytes', quantity: 1500 });
    await recordUsage(uow, { metric: 'storage_bytes', quantity: 1200 });
  });

  const totals = await usageForPeriod(worker, tenant, yesterday, today);
  assert.equal(totals.find((t) => t.metric === 'storage_bytes')?.quantity, 1200, 'the latest reading, not the sum');
});

test('AC1: a gauge read across several days takes the LATEST, not the sum', async () => {
  await withTenant(app, tenant, async (uow) => {
    await recordUsage(uow, { metric: 'storage_bytes', quantity: 500, at: yesterday });
    await recordUsage(uow, { metric: 'storage_bytes', quantity: 900, at: today });
  });

  const totals = await usageForPeriod(worker, tenant, yesterday, today);
  assert.equal(totals.find((t) => t.metric === 'storage_bytes')?.quantity, 900);
});

test('AC1: counters across several days ARE summed', async () => {
  await withTenant(app, tenant, async (uow) => {
    await recordUsage(uow, { metric: 'queries', quantity: 10, at: yesterday });
    await recordUsage(uow, { metric: 'queries', quantity: 5, at: today });
  });

  const totals = await usageForPeriod(worker, tenant, yesterday, today);
  assert.equal(totals.find((t) => t.metric === 'queries')?.quantity, 15);
});

test('AC1: usage is queryable per PERIOD — a narrower range excludes earlier days', async () => {
  await withTenant(app, tenant, async (uow) => {
    await recordUsage(uow, { metric: 'queries', quantity: 10, at: yesterday });
    await recordUsage(uow, { metric: 'queries', quantity: 5, at: today });
  });

  const onlyToday = await usageForPeriod(worker, tenant, today, today);
  assert.equal(onlyToday.find((t) => t.metric === 'queries')?.quantity, 5);
});

// --- AC1: storage measured and attributed -----------------------------------

test('AC1: storage is measured and attributed to the right tenant', async () => {
  // Table-level statistics are per table, not per tenant. This platform is
  // multi-tenant by row, so an approximation attributed to the wrong tenant is
  // worse than no reading at all.
  await withTenant(app, tenant, async (uow) => {
    for (let i = 0; i < 5; i += 1) {
      await audit(uow, {
        actorType: 'system',
        actorId: 'system',
        action: 'thing.happened',
        resourceType: 'organization',
        resourceId: tenant,
      });
    }
  });

  const readings = await measureStorage(worker);
  const mine = readings.find((r) => r.tenantId === tenant);
  const theirs = readings.find((r) => r.tenantId === other);

  assert.ok(mine !== undefined && mine.bytes > 0, 'the busy tenant must have measurable storage');
  assert.ok(
    theirs === undefined || theirs.bytes < mine.bytes,
    'an idle tenant must not be charged for a busy one',
  );
});

test('AC1: a measured reading can be recorded and read back', async () => {
  const readings = await measureStorage(worker);
  const mine = readings.find((r) => r.tenantId === tenant);
  assert.ok(mine);

  await withTenant(app, tenant, async (uow) => {
    await recordUsage(uow, { metric: 'storage_bytes', quantity: mine.bytes });
  });

  const totals = await usageForPeriod(worker, tenant, today, today);
  assert.equal(totals.find((t) => t.metric === 'storage_bytes')?.quantity, mine.bytes);
});

// --- AC2: no customer content -----------------------------------------------

test('AC2: a usage record has nowhere to put content (NFR-24, FR-243)', async () => {
  // Enforced by the SHAPE, not by review: the table is (tenant, period, metric,
  // quantity) and nothing else, so content cannot appear even by mistake.
  const columns = await worker.query<{ column_name: string; data_type: string }>(
    `SELECT column_name, data_type FROM information_schema.columns
      WHERE table_name = 'usage_record' ORDER BY column_name;`,
  );
  const names = columns.rows.map((c) => c.column_name).sort();
  assert.deepEqual(names, ['metric', 'period', 'quantity', 'tenant_id', 'updated_at']);

  // The only text column is constrained to a closed set of metric names.
  const textColumns = columns.rows.filter((c) => c.data_type === 'text').map((c) => c.column_name);
  assert.deepEqual(textColumns, ['metric'], 'a free-text column would become a place to write anything');
});

test('AC2: the database refuses a metric name outside the closed set', async () => {
  await assert.rejects(
    () =>
      worker.query(
        `INSERT INTO usage_record (tenant_id, period, metric, quantity) VALUES ($1, current_date, $2, 1);`,
        [tenant, 'customer_query_text'],
      ),
    /usage_record_metric_check|violates check constraint/,
  );
});

// --- isolation and validation ------------------------------------------------

test('usage records are tenant-isolated like every other table', async () => {
  await withTenant(app, tenant, async (uow) => {
    await recordUsage(uow, { metric: 'queries', quantity: 42 });
  });

  const seen = await withTenant(app, other, async (uow) => {
    const r = (await uow.client.query('SELECT count(*)::int AS n FROM usage_record;')) as {
      rows: Array<{ n: number }>;
    };
    return r.rows[0]?.n;
  });
  assert.equal(seen, 0);
});

test('a negative quantity is refused rather than clamped', async () => {
  // Clamping to zero would hide the bug while corrupting the meter.
  await withTenant(app, tenant, async (uow) => {
    await assert.rejects(() => recordUsage(uow, { metric: 'queries', quantity: -1 }), UsageError);
    await assert.rejects(() => recordUsage(uow, { metric: 'queries', quantity: 1.5 }), UsageError);
    await assert.rejects(() => recordUsage(uow, { metric: 'queries', quantity: Number.NaN }), UsageError);
  });
});

test('the database refuses a negative quantity even if the application is bypassed', async () => {
  await assert.rejects(
    () =>
      worker.query(
        `INSERT INTO usage_record (tenant_id, period, metric, quantity) VALUES ($1, current_date, 'queries', -5);`,
        [tenant],
      ),
    /violates check constraint/,
  );
});

test('periods are UTC days, so a boundary does not depend on server placement', () => {
  assert.equal(periodFor(new Date('2026-03-01T23:59:59Z')), '2026-03-01');
  assert.equal(periodFor(new Date('2026-03-02T00:00:01Z')), '2026-03-02');
});

test('exactly one metric is a gauge; the rest are counters', () => {
  const gauges = USAGE_METRICS.filter(isGauge);
  assert.deepEqual(gauges, ['storage_bytes']);
});

test('a tenant with no usage returns an empty result, not an error', async () => {
  assert.deepEqual(await usageForPeriod(worker, newId(), yesterday, today), []);
});

// --- the periodic meter -----------------------------------------------------
//
// `measureStorage` on its own is a function nobody calls, and a meter that is
// never read measures nothing. These cover the job that reads it.

test('the metering job records storage for every tenant it can see', async () => {
  await withTenant(app, tenant, async (uow) => {
    await audit(uow, {
      actorType: 'system',
      actorId: 'system',
      action: 'thing.happened',
      resourceType: 'organization',
      resourceId: tenant,
    });
  });

  const result = await meterStorageOnce(worker);
  assert.ok(result.tenantsMeasured > 0);
  assert.equal(result.failures, 0);

  const totals = await usageForPeriod(worker, tenant, today, today);
  const storage = totals.find((t) => t.metric === 'storage_bytes');
  assert.ok(storage !== undefined && storage.quantity > 0, 'the job must have written a reading');
});

test('running the meter twice REPLACES the reading rather than doubling it', async () => {
  // The gauge property, proven through the job rather than only through the
  // primitive — this is the path that will actually run in production.
  await meterStorageOnce(worker);
  const first = (await usageForPeriod(worker, tenant, today, today)).find((t) => t.metric === 'storage_bytes');

  await meterStorageOnce(worker);
  const second = (await usageForPeriod(worker, tenant, today, today)).find((t) => t.metric === 'storage_bytes');

  assert.equal(second?.quantity, first?.quantity, 'a second pass must not double the storage figure');
});

test('the reading is written UNDER the tenant scope, so RLS applies to it', async () => {
  // Measuring with the privileged credential and writing with it too would make
  // the one table nobody checks also the one table RLS never sees.
  await meterStorageOnce(worker);

  const visible = await withTenant(app, tenant, async (uow) => {
    const r = (await uow.client.query(`SELECT count(*)::int AS n FROM usage_record WHERE metric = 'storage_bytes';`)) as {
      rows: Array<{ n: number }>;
    };
    return r.rows[0]?.n ?? 0;
  });
  assert.equal(visible, 1, 'the tenant must see exactly its own reading through RLS');
});
