/**
 * Story 1.3 — transactional outbox, dispatcher ordering, and transactional job enqueue.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) with migrations applied.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { withTenant, withTransaction, emit, txAdapter } from '../../packages/shared/src/index.ts';
import { dispatchOnce, oncePerEvent, type Consumer } from '../../packages/audit/src/index.ts';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';

const TENANT_A = '018f3a1c-0000-7000-8000-00000000000a';
const AGG_1 = '018f3a1c-0000-7000-8000-000000000101';
const AGG_2 = '018f3a1c-0000-7000-8000-000000000102';

let app: pg.Client;
let worker: pg.Client;

async function cleanup(): Promise<void> {
  await worker.query('DELETE FROM outbox_consumption WHERE tenant_id = $1;', [TENANT_A]);
  await worker.query('DELETE FROM outbox WHERE tenant_id = $1;', [TENANT_A]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [TENANT_A]);
}

before(async () => {
  app = new pg.Client({ connectionString: APP_URL });
  worker = new pg.Client({ connectionString: WORKER_URL });
  await app.connect();
  await worker.connect();
  await cleanup();
  await worker.query(`INSERT INTO organizations (id, tenant_id, name) VALUES ($1, $1, 'Tenant A');`, [TENANT_A]);
});

beforeEach(async () => {
  await worker.query('DELETE FROM outbox_consumption WHERE tenant_id = $1;', [TENANT_A]);
  await worker.query('DELETE FROM outbox WHERE tenant_id = $1;', [TENANT_A]);
});

after(async () => {
  await cleanup();
  await app.end();
  await worker.end();
});

// --- AC1: atomicity --------------------------------------------------------

test('AC1: the write and its event commit together', async () => {
  await withTenant(app, TENANT_A, async (uow) => {
    await uow.client.query(`UPDATE organizations SET name = 'renamed' WHERE id = $1;`, [TENANT_A]);
    await emit(uow, {
      type: 'OrganizationRenamed',
      aggregateId: TENANT_A,
      aggregateVersion: 1,
      payload: { organizationId: TENANT_A },
    });
  });

  const org = await worker.query<{ name: string }>('SELECT name FROM organizations WHERE id = $1;', [TENANT_A]);
  const events = await worker.query('SELECT 1 FROM outbox WHERE tenant_id = $1;', [TENANT_A]);
  assert.equal(org.rows[0]?.name, 'renamed');
  assert.equal(events.rows.length, 1, 'the event must be committed alongside the write');
});

test('AC1: a rolled-back write leaves NO event — there is no publish-after-commit gap', async () => {
  await assert.rejects(() =>
    withTenant(app, TENANT_A, async (uow) => {
      await uow.client.query(`UPDATE organizations SET name = 'never' WHERE id = $1;`, [TENANT_A]);
      await emit(uow, {
        type: 'OrganizationRenamed',
        aggregateId: TENANT_A,
        aggregateVersion: 2,
        payload: { organizationId: TENANT_A },
      });
      throw new Error('deliberate failure after emit');
    }),
  );

  const org = await worker.query<{ name: string }>('SELECT name FROM organizations WHERE id = $1;', [TENANT_A]);
  const events = await worker.query('SELECT 1 FROM outbox WHERE tenant_id = $1;', [TENANT_A]);
  assert.notEqual(org.rows[0]?.name, 'never');
  assert.equal(events.rows.length, 0, 'a rolled-back write must leave no event behind');
});

test('emit is idempotent per eventId — a retried producer does not duplicate', async () => {
  const eventId = '018f3a1c-0000-7000-8000-0000000001ee';
  for (let i = 0; i < 2; i += 1) {
    await withTenant(app, TENANT_A, async (uow) => {
      await emit(uow, {
        eventId,
        type: 'OrganizationRenamed',
        aggregateId: TENANT_A,
        aggregateVersion: 1,
        payload: { organizationId: TENANT_A },
      });
    });
  }
  const rows = await worker.query('SELECT 1 FROM outbox WHERE event_id = $1;', [eventId]);
  assert.equal(rows.rows.length, 1);
});

test('the outbox is tenant-isolated like every other table', async () => {
  await withTenant(app, TENANT_A, async (uow) => {
    await emit(uow, {
      type: 'OrganizationRenamed',
      aggregateId: TENANT_A,
      aggregateVersion: 1,
      payload: { organizationId: TENANT_A },
    });
  });
  const other = '018f3a1c-0000-7000-8000-00000000000b';
  const seen = await withTenant(app, other, async (uow) => {
    const r = (await uow.client.query('SELECT count(*)::int AS n FROM outbox;')) as {
      rows: Array<{ n: number }>;
    };
    return r.rows[0]?.n;
  });
  assert.equal(seen, 0, "another tenant must not see this tenant's outbox");
});

// --- AC1: dispatcher -------------------------------------------------------

async function seed(aggregateId: string, versions: readonly number[]): Promise<void> {
  await withTenant(app, TENANT_A, async (uow) => {
    for (const v of versions) {
      await emit(uow, {
        type: 'PageVersionPublished',
        aggregateId,
        aggregateVersion: v,
        payload: { pageId: aggregateId, versionNumber: v },
      });
    }
  });
}

test('dispatcher publishes and marks rows, and a second pass is a no-op', async () => {
  await seed(AGG_1, [1, 2, 3]);
  const seen: number[] = [];
  const consumers = new Map<string, Consumer>([
    ['PageVersionPublished', async (e) => void seen.push(e.aggregateVersion)],
  ]);

  const first = await dispatchOnce(worker, consumers);
  assert.equal(first.published, 3);
  assert.deepEqual(seen, [1, 2, 3]);

  const second = await dispatchOnce(worker, consumers);
  assert.equal(second.published, 0, 'published rows must not be re-delivered by a later pass');
});

test('ORDERING: two concurrent dispatchers never reorder within an aggregate', async () => {
  // A single-dispatcher test cannot detect a reordering bug. This one runs two,
  // on separate connections, racing over the same aggregates.
  await seed(AGG_1, [1, 2, 3, 4, 5]);
  await seed(AGG_2, [1, 2, 3, 4, 5]);

  const observed = new Map<string, number[]>();
  const consumers = new Map<string, Consumer>([
    [
      'PageVersionPublished',
      async (e) => {
        const list = observed.get(e.aggregateId) ?? [];
        list.push(e.aggregateVersion);
        observed.set(e.aggregateId, list);
        // Widen the window in which a competing dispatcher could interleave.
        await new Promise((r) => setTimeout(r, 5));
      },
    ],
  ]);

  const second = new pg.Client({ connectionString: WORKER_URL });
  await second.connect();
  try {
    const [a, b] = await Promise.all([
      dispatchOnce(worker, consumers),
      dispatchOnce(second, consumers),
    ]);
    assert.equal(a.published + b.published, 10, 'every event must be published exactly once');
  } finally {
    await second.end();
  }

  for (const [aggregateId, versions] of observed) {
    const sorted = [...versions].sort((x, y) => x - y);
    assert.deepEqual(versions, sorted, `aggregate ${aggregateId} was delivered out of order: ${versions}`);
  }
});

test('a failing consumer stops ITS aggregate but not the others', async () => {
  await seed(AGG_1, [1, 2, 3]);
  await seed(AGG_2, [1, 2]);

  const consumers = new Map<string, Consumer>([
    [
      'PageVersionPublished',
      async (e) => {
        if (e.aggregateId === AGG_1 && e.aggregateVersion === 2) throw new Error('consumer exploded');
      },
    ],
  ]);

  const result = await dispatchOnce(worker, consumers);
  assert.equal(result.failed, 1);

  const stalled = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM outbox WHERE aggregate_id = $1 AND published_at IS NULL;',
    [AGG_1],
  );
  // v2 failed and v3 must NOT have been published ahead of it.
  assert.equal(stalled.rows[0]?.n, 2, 'a failure must not let a later version overtake it');

  const other = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM outbox WHERE aggregate_id = $1 AND published_at IS NOT NULL;',
    [AGG_2],
  );
  assert.equal(other.rows[0]?.n, 2, 'an unrelated aggregate must be unaffected');
});

test('a poison row stops retrying once it exceeds maxAttempts', async () => {
  await seed(AGG_1, [1]);
  const consumers = new Map<string, Consumer>([
    ['PageVersionPublished', async () => { throw new Error('always fails'); }],
  ]);
  for (let i = 0; i < 3; i += 1) await dispatchOnce(worker, consumers, { maxAttempts: 2 });

  const row = await worker.query<{ attempts: number }>(
    'SELECT attempts FROM outbox WHERE aggregate_id = $1;',
    [AGG_1],
  );
  assert.equal(row.rows[0]?.attempts, 2, 'attempts must stop incrementing at the cap, not grow forever');
});

test('ORDERING: a POISONED row blocks its aggregate — later versions must NOT overtake it', async () => {
  // Regression. The attempts filter used to live in the per-aggregate query, so an
  // exhausted row vanished from the result and the NEXT version published in its
  // place — the exact violation claim-by-aggregate exists to prevent. The earlier
  // poison test used a single-row aggregate and could not detect it.
  await seed(AGG_1, [1, 2, 3]);
  const consumers = new Map<string, Consumer>([
    ['PageVersionPublished', async (e) => { if (e.aggregateVersion === 2) throw new Error('poison'); }],
  ]);

  let lastResult;
  for (let i = 0; i < 4; i += 1) lastResult = await dispatchOnce(worker, consumers, { maxAttempts: 2 });

  const rows = await worker.query<{ aggregate_version: string; published_at: Date | null }>(
    'SELECT aggregate_version, published_at FROM outbox WHERE aggregate_id = $1 ORDER BY aggregate_version;',
    [AGG_1],
  );
  const published = new Map(rows.rows.map((r) => [r.aggregate_version, r.published_at !== null]));

  assert.equal(published.get('1'), true, 'v1 precedes the poison and must publish');
  assert.equal(published.get('2'), false, 'the poisoned row must not publish');
  assert.equal(published.get('3'), false, 'v3 MUST NOT overtake the poisoned v2');
  assert.ok((lastResult?.blocked ?? 0) > 0, 'the stall must be reported so an operator can see it');
});

test('a blocked aggregate does not stall unrelated aggregates', async () => {
  await seed(AGG_1, [1, 2]);
  await seed(AGG_2, [1, 2]);
  const consumers = new Map<string, Consumer>([
    ['PageVersionPublished', async (e) => { if (e.aggregateId === AGG_1) throw new Error('poison'); }],
  ]);
  for (let i = 0; i < 4; i += 1) await dispatchOnce(worker, consumers, { maxAttempts: 1 });

  const other = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM outbox WHERE aggregate_id = $1 AND published_at IS NOT NULL;',
    [AGG_2],
  );
  assert.equal(other.rows[0]?.n, 2, 'blocking is per aggregate, never global');
});

// --- AC1: consumer idempotency --------------------------------------------

test('oncePerEvent makes a duplicate delivery a no-op', async () => {
  let sideEffects = 0;
  const event = { eventId: '018f3a1c-0000-7000-8000-0000000002aa', tenantId: TENANT_A };

  const first = await withTransaction(worker, (tx) =>
    oncePerEvent(tx, event, 'test-consumer', async () => void (sideEffects += 1)),
  );
  const second = await withTransaction(worker, (tx) =>
    oncePerEvent(tx, event, 'test-consumer', async () => void (sideEffects += 1)),
  );

  assert.equal(first, true);
  assert.equal(second, false);
  assert.equal(sideEffects, 1, 'at-least-once delivery must not produce at-least-once side effects');
});

test('oncePerEvent is per consumer — a different consumer still runs', async () => {
  const event = { eventId: '018f3a1c-0000-7000-8000-0000000002bb', tenantId: TENANT_A };
  assert.equal(await withTransaction(worker, (tx) => oncePerEvent(tx, event, 'consumer-a', async () => {})), true);
  assert.equal(await withTransaction(worker, (tx) => oncePerEvent(tx, event, 'consumer-b', async () => {})), true);
});

test('oncePerEvent: a throwing handler ROLLS BACK its claim — the event is retried, not lost', async () => {
  // Regression. Outside a transaction the claim auto-committed, so a throwing
  // handler left the event permanently marked consumed but never processed.
  // Requiring a TransactionScope makes that impossible to express.
  const event = { eventId: '018f3a1c-0000-7000-8000-0000000002cc', tenantId: TENANT_A };
  let ran = 0;

  await assert.rejects(() =>
    withTransaction(worker, (tx) =>
      oncePerEvent(tx, event, 'flaky', async () => {
        ran += 1;
        throw new Error('handler failed');
      }),
    ),
  );

  const retried = await withTransaction(worker, (tx) =>
    oncePerEvent(tx, event, 'flaky', async () => void (ran += 1)),
  );
  assert.equal(retried, true, 'the claim must have rolled back so the event can be retried');
  assert.equal(ran, 2, 'the handler must run again after a failure, not be silently skipped');
});

// --- AC3: transactional job enqueue ---------------------------------------

test('AC3: a job enqueued in a rolled-back transaction does NOT survive', async () => {
  // Without the `db` option pg-boss uses its own pool and the job outlives the
  // failed write — the exact bug AD-13 exists to prevent.
  const boss = new PgBoss({ connectionString: WORKER_URL, schema: 'pgboss' });
  await boss.start();
  const queue = 'story-1-3-rollback-probe';
  await boss.createQueue(queue);
  await worker.query('DELETE FROM pgboss.job WHERE name = $1;', [queue]);

  try {
    const client = new pg.Client({ connectionString: WORKER_URL });
    await client.connect();
    try {
      await assert.rejects(() =>
        withTenant(client, TENANT_A, async (uow) => {
          await boss.send(queue, { probe: 'rolled-back' }, { db: txAdapter(uow) });
          throw new Error('deliberate rollback');
        }),
      );
    } finally {
      await client.end();
    }

    const survived = await worker.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = $1;`,
      [queue],
    );
    assert.equal(survived.rows[0]?.n, 0, 'the job must roll back with the transaction that enqueued it');
  } finally {
    await boss.stop({ graceful: false }).catch(() => undefined);
  }
});

test('AC3: a job enqueued in a COMMITTED transaction does survive', async () => {
  const boss = new PgBoss({ connectionString: WORKER_URL, schema: 'pgboss' });
  await boss.start();
  const queue = 'story-1-3-commit-probe';
  await boss.createQueue(queue);
  // Jobs persist across runs; assert on a clean slate rather than an absolute
  // count that grows every time the suite executes.
  await worker.query('DELETE FROM pgboss.job WHERE name = $1;', [queue]);

  try {
    const client = new pg.Client({ connectionString: WORKER_URL });
    await client.connect();
    try {
      await withTenant(client, TENANT_A, async (uow) => {
        await boss.send(queue, { probe: 'committed' }, { db: txAdapter(uow) });
      });
    } finally {
      await client.end();
    }

    const present = await worker.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pgboss.job WHERE name = $1;`,
      [queue],
    );
    assert.equal(present.rows[0]?.n, 1, 'a committed enqueue must persist');
  } finally {
    await boss.stop({ graceful: false }).catch(() => undefined);
  }
});
