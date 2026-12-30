/**
 * Story 1.5 — the retention floor, enforced against the real database.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) with migrations applied.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant, audit, newId, RETENTION_FLOOR_DAYS, RetentionFloorError } from '../../packages/shared/src/index.ts';
import {
  chainOnce,
  deletable,
  extendRetention,
  applyTenantRetention,
  setTenantRetention,
  effectiveRetentionDays,
  retentionOrphans,
} from '../../packages/audit/src/index.ts';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';
const OWNER_URL = 'postgres://wikern_owner:wikern_dev_only@postgres:5432/wikern';

const TENANT = '018f3a1c-0000-7000-8000-00000000aa01';

let app: pg.Client;
let worker: pg.Client;
let owner: pg.Client;

async function reset(): Promise<void> {
  await owner.query('ALTER TABLE audit_event DISABLE TRIGGER USER;');
  await owner.query('DELETE FROM audit_event WHERE tenant_id = $1;', [TENANT]);
  await owner.query('ALTER TABLE audit_event ENABLE TRIGGER USER;');
  // 0007 refuses deletion of a LIVE retention row, so teardown disables the
  // guard the same way it disables the append-only trigger above. That both
  // tests clean-up needs a privileged connection is the cost of enforcing
  // immutability in the database; EN-3's drop-and-migrate reset retires it.
  await owner.query('ALTER TABLE record_retention DISABLE TRIGGER USER;');
  await owner.query('DELETE FROM record_retention WHERE tenant_id = $1;', [TENANT]);
  await owner.query('ALTER TABLE record_retention ENABLE TRIGGER USER;');
  await owner.query('DELETE FROM tenant_retention WHERE tenant_id = $1;', [TENANT]);
  await worker.query('DELETE FROM outbox WHERE tenant_id = $1;', [TENANT]);
  await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [TENANT]);
  await worker.query(`INSERT INTO organizations (id, tenant_id, name) VALUES ($1,$1,'t') ON CONFLICT DO NOTHING;`, [TENANT]);
}

async function recordAudit(action: string): Promise<void> {
  await withTenant(app, TENANT, async (uow) => {
    await audit(uow, {
      actorType: 'system',
      actorId: 'system',
      action,
      resourceType: 'organization',
      resourceId: TENANT,
    });
  });
}

before(async () => {
  app = new pg.Client({ connectionString: APP_URL });
  worker = new pg.Client({ connectionString: WORKER_URL });
  owner = new pg.Client({ connectionString: OWNER_URL });
  await app.connect();
  await worker.connect();
  await owner.connect();
});

beforeEach(reset);

after(async () => {
  await app.end();
  await worker.end();
  await owner.end();
});

// --- AC1: every record carries a retention expiry ---------------------------

test('AC1: a chained audit record gets retention 400 days out', async () => {
  await recordAudit('a.one');
  await chainOnce(worker, newId);

  const rows = await worker.query<{ retained_until: Date; occurred_at: Date }>(
    `SELECT r.retained_until, a.occurred_at
     FROM audit_event a
     JOIN record_retention r
       ON r.tenant_id = a.tenant_id AND r.record_type = 'audit_event' AND r.record_id = a.id
     WHERE a.tenant_id = $1;`,
    [TENANT],
  );
  assert.equal(rows.rows.length, 1, 'the ledger row must have a retention row');

  const { retained_until: until, occurred_at: occurred } = rows.rows[0]!;
  const days = Math.round((until.getTime() - occurred.getTime()) / 86_400_000);
  assert.equal(days, RETENTION_FLOOR_DAYS);
});

test('AC1: retention commits with the record — a rolled-back chain leaves neither', async () => {
  await recordAudit('a.one');

  // Force a failure AFTER both the ledger row and its retention row are inserted.
  // The chainer's order is: insert ledger -> insert retention -> mark the journal
  // row chained. Breaking that last step is what actually exercises atomicity;
  // breaking the first would only prove retention was never written.
  await owner.query(`
    CREATE OR REPLACE FUNCTION test_break_chain() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'deliberate failure after retention was written'; END; $$;
  `);
  await owner.query(`
    CREATE TRIGGER test_break_chain_trigger BEFORE UPDATE ON outbox
    FOR EACH ROW WHEN (NEW.published_at IS NOT NULL) EXECUTE FUNCTION test_break_chain();
  `);

  try {
    await assert.rejects(() => chainOnce(worker, newId), /deliberate failure/);
  } finally {
    await owner.query('DROP TRIGGER IF EXISTS test_break_chain_trigger ON outbox;');
    await owner.query('DROP FUNCTION IF EXISTS test_break_chain();');
  }

  const ledger = await worker.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit_event WHERE tenant_id = $1;`,
    [TENANT],
  );
  const retention = await worker.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM record_retention WHERE tenant_id = $1;`,
    [TENANT],
  );
  assert.equal(ledger.rows[0]?.n, 0, 'a failed chain must leave no ledger row');
  assert.equal(retention.rows[0]?.n, 0, 'a failed chain must leave no retention row');
});

test('AC1: no ledger row is ever left without retention', async () => {
  for (const a of ['a.one', 'a.two', 'a.three']) await recordAudit(a);
  await chainOnce(worker, newId);
  assert.equal(await retentionOrphans(worker), 0, 'an orphan would be invisible to the deletion guard');
});

// --- AC2: upward only -------------------------------------------------------

test('AC2: the DATABASE rejects a tenant retention below the floor', async () => {
  // Not redundant with the application check: this is what stops a migration, a
  // support script, or a future admin surface writing a value the app refuses.
  await assert.rejects(
    () =>
      owner.query('INSERT INTO tenant_retention (tenant_id, retention_days) VALUES ($1, $2);', [
        TENANT,
        RETENTION_FLOOR_DAYS - 1,
      ]),
    /tenant_retention_at_or_above_floor/,
  );
});

test('AC2: the APPLICATION rejects a value below the floor with a named error', async () => {
  await assert.rejects(
    () => setTenantRetention(app, TENANT, RETENTION_FLOOR_DAYS - 1),
    (error: unknown) => {
      assert.ok(error instanceof RetentionFloorError);
      assert.equal(error.floorDays, RETENTION_FLOOR_DAYS);
      return true;
    },
  );
});

test('AC2: a REJECTED attempt is audited, and the audit survives the rejection', async () => {
  // The rejection throws, so anything audited inside the caller's transaction
  // would roll back with it. An attempt to shorten evidence retention is exactly
  // what must survive its own rejection.
  await assert.rejects(() => setTenantRetention(app, TENANT, 30));

  const journalled = await worker.query<{ payload: { action: string } }>(
    `SELECT payload FROM outbox WHERE tenant_id = $1 AND kind = 'audit';`,
    [TENANT],
  );
  assert.ok(
    journalled.rows.some((r) => r.payload.action === 'tenant.retention.rejected'),
    'the rejected attempt must be audited',
  );

  // And the configuration itself was not changed.
  assert.equal(await effectiveRetentionDays(worker, TENANT), RETENTION_FLOOR_DAYS);
});

test('AC2: an accepted raise is also audited', async () => {
  await setTenantRetention(app, TENANT, RETENTION_FLOOR_DAYS + 100);
  const journalled = await worker.query<{ payload: { action: string } }>(
    `SELECT payload FROM outbox WHERE tenant_id = $1 AND kind = 'audit';`,
    [TENANT],
  );
  assert.ok(journalled.rows.some((r) => r.payload.action === 'tenant.retention.raised'));
  assert.equal(await effectiveRetentionDays(worker, TENANT), RETENTION_FLOOR_DAYS + 100);
});

test('AC2: a value at or above the floor is accepted', async () => {
  await withTenant(app, TENANT, async (uow) => {
    await applyTenantRetention(uow, RETENTION_FLOOR_DAYS + 365);
  });
  assert.equal(await effectiveRetentionDays(worker, TENANT), RETENTION_FLOOR_DAYS + 365);
});

test('AC2: raising retention EXTENDS existing records, not just future ones', async () => {
  await recordAudit('a.one');
  await chainOnce(worker, newId);

  const before = await worker.query<{ retained_until: Date }>(
    `SELECT retained_until FROM record_retention WHERE tenant_id = $1;`,
    [TENANT],
  );

  await withTenant(app, TENANT, async (uow) => {
    await applyTenantRetention(uow, RETENTION_FLOOR_DAYS + 365);
  });

  const after = await worker.query<{ retained_until: Date }>(
    `SELECT retained_until FROM record_retention WHERE tenant_id = $1;`,
    [TENANT],
  );
  assert.ok(
    after.rows[0]!.retained_until > before.rows[0]!.retained_until,
    'an operator raising a policy expects it to apply to what they already have',
  );
});

test('AC2: lowering is impossible even when explicitly attempted', async () => {
  await withTenant(app, TENANT, async (uow) => {
    await applyTenantRetention(uow, 1000);
  });
  await withTenant(app, TENANT, async (uow) => {
    // GREATEST makes this a no-op rather than a reduction.
    await applyTenantRetention(uow, RETENTION_FLOOR_DAYS);
  });
  assert.equal(await effectiveRetentionDays(worker, TENANT), 1000);
});

test('AC2: effective retention falls back to the floor when unconfigured', async () => {
  assert.equal(await effectiveRetentionDays(worker, TENANT), RETENTION_FLOOR_DAYS);
});

// --- AC3: nothing can delete a retained record ------------------------------

test('AC3: deletable() never returns a retained record', async () => {
  await recordAudit('a.one');
  await chainOnce(worker, newId);
  const candidates = await deletable(worker, 'audit_event');
  assert.ok(
    !candidates.some((c) => c.tenantId === TENANT),
    'a record 400 days from expiry must not be a deletion candidate',
  );
});

test('AC3: the boundary — one second before expiry is retained, one second after is not', async () => {
  // A retention check that only passes in the middle of the window has not tested
  // the edge that matters.
  //
  // Two records rather than one rewritten record: 0007 refuses to move
  // retention backwards, so the old approach (write a future value, then update
  // it into the past) is now itself a violation. Writing each side of the
  // boundary as its own INSERT tests the same predicate without asking the
  // database to do something the product forbids.
  const retained = newId();
  const expired = newId();

  await withTenant(app, TENANT, async (uow) => {
    await extendRetention(uow, 'audit_event', retained, new Date(Date.now() + 1000));
    await extendRetention(uow, 'audit_event', expired, new Date(Date.now() - 1000));
  });

  const candidates = await deletable(worker, 'audit_event');
  assert.ok(
    !candidates.some((c) => c.recordId === retained),
    'still retained one second before expiry',
  );
  assert.ok(
    candidates.some((c) => c.recordId === expired),
    'eligible one second after expiry',
  );
});

// --- AC3 in the DATABASE: the paths a CI regex cannot see -------------------
//
// Story 1.5 enforced AC3 with `deletable()` plus a source-scanning CI rule.
// These tests exist because that rule is structurally blind to TRUNCATE, to
// dynamically-built SQL, and to anyone with a psql prompt. Each one below is a
// real bypass of the shipped guard, and each is now refused by 0007.

test('AC3: TRUNCATE on audit_event is refused — the CI rule cannot see it', async () => {
  await recordAudit('a.one');
  await chainOnce(worker, newId);
  await assert.rejects(
    () => owner.query('TRUNCATE TABLE audit_event;'),
    /TRUNCATE is refused/,
    'a row-level trigger never fires on TRUNCATE; this needs its own guard',
  );
});

test('AC3: TRUNCATE on record_retention is refused', async () => {
  await recordAudit('a.one');
  await chainOnce(worker, newId);
  await assert.rejects(() => owner.query('TRUNCATE TABLE record_retention;'), /TRUNCATE is refused/);
});

test('AC3: a LIVE retention row cannot be deleted, even by the owner', async () => {
  // Without this the ledger's protection is one statement away from moot:
  // delete the retention row and the record it protects becomes
  // indistinguishable from one that was never retained.
  await recordAudit('a.one');
  await chainOnce(worker, newId);

  await assert.rejects(
    () => owner.query('DELETE FROM record_retention WHERE tenant_id = $1;', [TENANT]),
    /is live until/,
  );

  assert.equal(await retentionOrphans(worker), 0, 'the record must still be protected');
});

test('AC3: an EXPIRED retention row CAN be deleted — the table must not grow forever', async () => {
  // The mirror of the test above. A guard that refuses every delete would make
  // FR-198's future expiry job impossible to build.
  const expired = newId();
  await withTenant(app, TENANT, async (uow) => {
    await extendRetention(uow, 'audit_event', expired, new Date(Date.now() - 1000));
  });

  const result = await owner.query('DELETE FROM record_retention WHERE tenant_id = $1 AND record_id = $2;', [
    TENANT,
    expired,
  ]);
  assert.equal(result.rowCount, 1, 'an expired row is deletable');
});

test('AC3: retention cannot be moved backwards by direct SQL', async () => {
  // `extendRetention` uses GREATEST so the application cannot shorten a window.
  // This is the same statement issued by someone who is not using it.
  const recordId = newId();
  const until = new Date(Date.now() + 86_400_000 * 100);
  await withTenant(app, TENANT, async (uow) => {
    await extendRetention(uow, 'audit_event', recordId, until);
  });

  await assert.rejects(
    () =>
      owner.query('UPDATE record_retention SET retained_until = now() WHERE tenant_id = $1 AND record_id = $2;', [
        TENANT,
        recordId,
      ]),
    /may only be extended/,
  );

  const row = await worker.query<{ retained_until: Date }>(
    'SELECT retained_until FROM record_retention WHERE tenant_id = $1 AND record_id = $2;',
    [TENANT, recordId],
  );
  assert.equal(row.rows[0]!.retained_until.toISOString(), until.toISOString(), 'unchanged');
});

test('AC3: extending retention forward still works', async () => {
  // The upward-only trigger must not break the mechanism FR-230 depends on.
  const recordId = newId();
  const near = new Date(Date.now() + 86_400_000 * 10);
  const far = new Date(Date.now() + 86_400_000 * 100);

  await withTenant(app, TENANT, async (uow) => {
    await extendRetention(uow, 'audit_event', recordId, near);
    await extendRetention(uow, 'audit_event', recordId, far);
  });

  const row = await worker.query<{ retained_until: Date }>(
    'SELECT retained_until FROM record_retention WHERE tenant_id = $1 AND record_id = $2;',
    [TENANT, recordId],
  );
  assert.equal(row.rows[0]!.retained_until.toISOString(), far.toISOString());
});

// --- FR-230: reuse extends retention ---------------------------------------

test('FR-230: extendRetention raises retention and never lowers it', async () => {
  const recordId = newId();
  const base = new Date(Date.now() + 86_400_000 * 10);
  const later = new Date(Date.now() + 86_400_000 * 100);

  await withTenant(app, TENANT, async (uow) => {
    await extendRetention(uow, 'audit_event', recordId, base);
    await extendRetention(uow, 'audit_event', recordId, later);
    // A shorter value must be ignored, not applied.
    await extendRetention(uow, 'audit_event', recordId, base);
  });

  const row = await worker.query<{ retained_until: Date }>(
    `SELECT retained_until FROM record_retention WHERE tenant_id = $1 AND record_id = $2;`,
    [TENANT, recordId],
  );
  assert.equal(row.rows[0]!.retained_until.toISOString(), later.toISOString());
});

test('retention rows are tenant-isolated like every other table', async () => {
  await recordAudit('a.one');
  await chainOnce(worker, newId);
  const other = '018f3a1c-0000-7000-8000-00000000aa02';
  const seen = await withTenant(app, other, async (uow) => {
    const r = (await uow.client.query('SELECT count(*)::int AS n FROM record_retention;')) as {
      rows: Array<{ n: number }>;
    };
    return r.rows[0]?.n;
  });
  assert.equal(seen, 0);
});
