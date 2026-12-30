/**
 * Story 1.4 — append-only, hash-chained audit ledger.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) with migrations applied.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant, audit, newId } from '../../packages/shared/src/index.ts';
import { chainOnce, verifyChain, hashContent } from '../../packages/audit/src/index.ts';

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';
const OWNER_URL = 'postgres://wikern_owner:wikern_dev_only@postgres:5432/wikern';

const TENANT_A = '018f3a1c-0000-7000-8000-0000000004aa';
const TENANT_B = '018f3a1c-0000-7000-8000-0000000004bb';

let app: pg.Client;
let worker: pg.Client;
let owner: pg.Client;

async function reset(): Promise<void> {
  for (const t of [TENANT_A, TENANT_B]) {
    // audit_event is append-only by trigger; only a superuser can clear it, which
    // is itself a demonstration of the guarantee.
    await owner.query('ALTER TABLE audit_event DISABLE TRIGGER USER;');
    await owner.query('DELETE FROM audit_event WHERE tenant_id = $1;', [t]);
    await owner.query('ALTER TABLE audit_event ENABLE TRIGGER USER;');
    await worker.query('DELETE FROM outbox WHERE tenant_id = $1;', [t]);
    await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [t]);
    await worker.query(`INSERT INTO organizations (id, tenant_id, name) VALUES ($1,$1,'t') ON CONFLICT DO NOTHING;`, [t]);
  }
}

async function record(tenantId: string, action: string, resourceId: string): Promise<void> {
  await withTenant(app, tenantId, async (uow) => {
    await audit(uow, {
      actorType: 'system',
      actorId: 'system',
      action,
      resourceType: 'organization',
      resourceId,
      resourceVersion: 1,
      afterHash: hashContent({ name: action }),
      changedFields: ['name'],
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

// --- AC1 / AC3: journal then chain ------------------------------------------

test('AC3: the audit entry commits with the write, in one transaction', async () => {
  await withTenant(app, TENANT_A, async (uow) => {
    await uow.client.query(`UPDATE organizations SET name = 'audited' WHERE id = $1;`, [TENANT_A]);
    await audit(uow, {
      actorType: 'system',
      actorId: 'system',
      action: 'organization.renamed',
      resourceType: 'organization',
      resourceId: TENANT_A,
    });
  });
  const journalled = await worker.query(`SELECT 1 FROM outbox WHERE tenant_id = $1 AND kind = 'audit';`, [TENANT_A]);
  assert.equal(journalled.rows.length, 1);
});

test('AC3: a rolled-back write leaves NO audit entry — an unaudited write is impossible', async () => {
  await assert.rejects(() =>
    withTenant(app, TENANT_A, async (uow) => {
      await audit(uow, {
        actorType: 'system',
        actorId: 'system',
        action: 'organization.renamed',
        resourceType: 'organization',
        resourceId: TENANT_A,
      });
      throw new Error('deliberate rollback');
    }),
  );
  const journalled = await worker.query(`SELECT 1 FROM outbox WHERE tenant_id = $1 AND kind = 'audit';`, [TENANT_A]);
  assert.equal(journalled.rows.length, 0);
});

test('AC3: audit rows are NOT consumed by the event dispatcher', async () => {
  await record(TENANT_A, 'organization.created', TENANT_A);
  const kinds = await worker.query<{ kind: string }>('SELECT kind FROM outbox WHERE tenant_id = $1;', [TENANT_A]);
  assert.deepEqual(
    kinds.rows.map((r) => r.kind),
    ['audit'],
  );
});

// --- AC4: the chain ---------------------------------------------------------

test('AC4: chaining assigns sequence from 1 and links each record to its predecessor', async () => {
  for (const action of ['a.one', 'a.two', 'a.three']) await record(TENANT_A, action, TENANT_A);
  await chainOnce(worker, newId);

  // Asserted on THIS tenant's ledger, not on the global chained count: the
  // chainer spans tenants by design, so any other test that writes an audit
  // entry inflates that total. A count that only holds when the file runs alone
  // is not a test.
  const rows = await worker.query<{ sequence: string; previous_hash: string; record_hash: string }>(
    'SELECT sequence, previous_hash, record_hash FROM audit_event WHERE tenant_id = $1 ORDER BY sequence;',
    [TENANT_A],
  );
  assert.deepEqual(rows.rows.map((r) => Number(r.sequence)), [1, 2, 3]);
  assert.match(rows.rows[0]!.previous_hash, /^0{64}$/, 'genesis must be the documented constant, not null');
  assert.equal(rows.rows[1]!.previous_hash, rows.rows[0]!.record_hash);
  assert.equal(rows.rows[2]!.previous_hash, rows.rows[1]!.record_hash);
});

test('AC4: a freshly chained ledger verifies intact', async () => {
  for (const action of ['a.one', 'a.two']) await record(TENANT_A, action, TENANT_A);
  await chainOnce(worker, newId);
  const v = await verifyChain(worker, TENANT_A);
  assert.equal(v.intact, true, JSON.stringify(v.firstBreak));
  assert.equal(v.recordsChecked, 2);
});

test('chaining is idempotent — a second pass chains nothing for this tenant', async () => {
  await record(TENANT_A, 'a.one', TENANT_A);
  await chainOnce(worker, newId);
  const after = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM audit_event WHERE tenant_id = $1;',
    [TENANT_A],
  );
  assert.equal(after.rows[0]?.n, 1);

  await chainOnce(worker, newId);
  const again = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM audit_event WHERE tenant_id = $1;',
    [TENANT_A],
  );
  assert.equal(again.rows[0]?.n, 1, 'a second pass must not re-chain this tenant');
});

test('sequences are per tenant — two tenants both start at 1', async () => {
  await record(TENANT_A, 'a.one', TENANT_A);
  await record(TENANT_B, 'b.one', TENANT_B);
  await chainOnce(worker, newId);
  const a = await worker.query<{ sequence: string }>('SELECT sequence FROM audit_event WHERE tenant_id = $1;', [TENANT_A]);
  const b = await worker.query<{ sequence: string }>('SELECT sequence FROM audit_event WHERE tenant_id = $1;', [TENANT_B]);
  assert.equal(Number(a.rows[0]?.sequence), 1);
  assert.equal(Number(b.rows[0]?.sequence), 1);
  assert.equal((await verifyChain(worker, TENANT_A)).intact, true);
  assert.equal((await verifyChain(worker, TENANT_B)).intact, true);
});

test('CONCURRENCY: two chainers produce one unbroken chain, no duplicate sequences', async () => {
  // A single-chainer test cannot detect a fork. Two chainers assigning sequence
  // numbers concurrently would produce records claiming the same predecessor.
  for (let i = 0; i < 12; i += 1) await record(TENANT_A, `a.${i}`, TENANT_A);

  const second = new pg.Client({ connectionString: WORKER_URL });
  await second.connect();
  try {
    await Promise.all([chainOnce(worker, newId), chainOnce(second, newId)]);
    const mine = await worker.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM audit_event WHERE tenant_id = $1;',
      [TENANT_A],
    );
    assert.equal(mine.rows[0]?.n, 12, 'every entry chained exactly once, no duplicates');
  } finally {
    await second.end();
  }

  const v = await verifyChain(worker, TENANT_A);
  assert.equal(v.intact, true, `chain forked: ${JSON.stringify(v.firstBreak)}`);
  assert.equal(v.recordsChecked, 12);
});

// --- AC1: append-only -------------------------------------------------------

test('AC1: UPDATE on audit_event is refused', async () => {
  await record(TENANT_A, 'a.one', TENANT_A);
  await chainOnce(worker, newId);
  // Either layer refusing is a pass; which one fires first is an implementation
  // detail. The layers are tested independently below.
  await assert.rejects(
    () => worker.query(`UPDATE audit_event SET action = 'tampered' WHERE tenant_id = $1;`, [TENANT_A]),
    /append-only|permission denied/,
  );
});

test('AC1: DELETE on audit_event is refused', async () => {
  await record(TENANT_A, 'a.one', TENANT_A);
  await chainOnce(worker, newId);
  await assert.rejects(
    () => worker.query('DELETE FROM audit_event WHERE tenant_id = $1;', [TENANT_A]),
    /append-only|permission denied/,
  );
});

test('AC1 layer 1: privileges are revoked even from the table OWNER', async () => {
  // wikern_worker owns audit_event. Ownership alone would normally carry full
  // privileges, so the revoke is what stops the first, easiest mutation attempt.
  const priv = await worker.query<{ can_update: boolean; can_delete: boolean }>(
    `SELECT has_table_privilege('wikern_worker', 'audit_event', 'UPDATE') AS can_update,
            has_table_privilege('wikern_worker', 'audit_event', 'DELETE') AS can_delete;`,
  );
  assert.equal(priv.rows[0]?.can_update, false);
  assert.equal(priv.rows[0]?.can_delete, false);
});

test('AC1 layer 2: the trigger fires even if privileges are restored', async () => {
  // The owner can silently GRANT itself back. The trigger is what makes
  // append-only a guarantee rather than a revocable policy — so it must be
  // proven reachable, not assumed. Without this test the trigger is dead code.
  await record(TENANT_A, 'a.one', TENANT_A);
  await chainOnce(worker, newId);

  await owner.query('GRANT UPDATE, DELETE ON audit_event TO wikern_worker;');
  try {
    await assert.rejects(
      () => worker.query(`UPDATE audit_event SET action = 'tampered' WHERE tenant_id = $1;`, [TENANT_A]),
      /append-only \(AD-18\)/,
    );
    await assert.rejects(
      () => worker.query('DELETE FROM audit_event WHERE tenant_id = $1;', [TENANT_A]),
      /append-only \(AD-18\)/,
    );
  } finally {
    await owner.query('REVOKE UPDATE, DELETE ON audit_event FROM wikern_worker;');
  }
});

// --- AC4: the verifier distinguishes the three break modes ------------------

test('verifier detects a MODIFIED record as a record-hash mismatch', async () => {
  for (const a of ['a.one', 'a.two', 'a.three']) await record(TENANT_A, a, TENANT_A);
  await chainOnce(worker, newId);

  // Only a superuser can defeat the trigger — which is the point of AD-18's
  // external anchoring at V1, and is exactly the attacker this verifier models.
  await owner.query('ALTER TABLE audit_event DISABLE TRIGGER USER;');
  await owner.query(`UPDATE audit_event SET action = 'tampered' WHERE tenant_id = $1 AND sequence = 2;`, [TENANT_A]);
  await owner.query('ALTER TABLE audit_event ENABLE TRIGGER USER;');

  const v = await verifyChain(worker, TENANT_A);
  assert.equal(v.intact, false);
  assert.equal(v.firstBreak?.kind, 'record-hash-mismatch');
  assert.equal(v.firstBreak?.atSequence, 2);
});

test('verifier detects a DELETED record as a sequence gap', async () => {
  for (const a of ['a.one', 'a.two', 'a.three']) await record(TENANT_A, a, TENANT_A);
  await chainOnce(worker, newId);

  await owner.query('ALTER TABLE audit_event DISABLE TRIGGER USER;');
  await owner.query('DELETE FROM audit_event WHERE tenant_id = $1 AND sequence = 2;', [TENANT_A]);
  await owner.query('ALTER TABLE audit_event ENABLE TRIGGER USER;');

  const v = await verifyChain(worker, TENANT_A);
  assert.equal(v.intact, false);
  assert.equal(v.firstBreak?.kind, 'sequence-gap');
  assert.equal(v.firstBreak?.atSequence, 2);
});

test('verifier detects a re-pointed predecessor as a predecessor mismatch', async () => {
  for (const a of ['a.one', 'a.two']) await record(TENANT_A, a, TENANT_A);
  await chainOnce(worker, newId);

  await owner.query('ALTER TABLE audit_event DISABLE TRIGGER USER;');
  await owner.query(
    `UPDATE audit_event SET previous_hash = repeat('f', 64) WHERE tenant_id = $1 AND sequence = 2;`,
    [TENANT_A],
  );
  await owner.query('ALTER TABLE audit_event ENABLE TRIGGER USER;');

  const v = await verifyChain(worker, TENANT_A);
  assert.equal(v.intact, false);
  assert.equal(v.firstBreak?.kind, 'predecessor-mismatch');
  assert.equal(v.firstBreak?.atSequence, 2);
});

test('REGRESSION: rewriting preserved evidence breaks the chain', async () => {
  // preserved_before/preserved_after were outside the hashed field set, so inlined
  // evidence could be rewritten while the chain still verified as intact.
  await record(TENANT_A, 'a.one', TENANT_A);
  await chainOnce(worker, newId);

  await owner.query('ALTER TABLE audit_event DISABLE TRIGGER USER;');
  await owner.query(
    `UPDATE audit_event SET evidence_preserved = true, preserved_after_hash = repeat('c', 64)
     WHERE tenant_id = $1 AND sequence = 1;`,
    [TENANT_A],
  );
  await owner.query('ALTER TABLE audit_event ENABLE TRIGGER USER;');

  const v = await verifyChain(worker, TENANT_A);
  assert.equal(v.intact, false, 'altering preserved evidence must break the chain');
  assert.equal(v.firstBreak?.kind, 'record-hash-mismatch');
});

test('REGRESSION: a malformed journal entry is REJECTED, not immortalised', async () => {
  // The ledger is append-only: a garbage record written once can never be
  // corrected or removed. The chainer used to default missing fields to empty
  // strings and write them anyway.
  await worker.query(
    `INSERT INTO outbox (id, event_id, kind, type, version, tenant_id, aggregate_id,
       aggregate_version, occurred_at, payload)
     VALUES (gen_random_uuid(), gen_random_uuid(), 'audit', 'AuditRecorded', 1, $1, $1, 1, now(),
       '{"actorType":"system"}'::jsonb);`,
    [TENANT_A],
  );

  const result = await chainOnce(worker, newId);
  assert.ok(result.rejected >= 1, 'the malformed entry must be rejected');

  const ledger = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM audit_event WHERE tenant_id = $1;',
    [TENANT_A],
  );
  assert.equal(ledger.rows[0]?.n, 0);

  const attempts = await worker.query<{ attempts: number; last_error: string }>(
    `SELECT attempts, last_error FROM outbox WHERE tenant_id = $1 AND kind = 'audit';`,
    [TENANT_A],
  );
  assert.equal(attempts.rows[0]?.attempts, 1, 'the failure must be recorded so it surfaces');
  assert.match(attempts.rows[0]?.last_error ?? '', /missing required field/);
});

test('REGRESSION: an exhausted entry blocks its tenant, later entries do not overtake it', async () => {
  await worker.query(
    `INSERT INTO outbox (id, event_id, kind, type, version, tenant_id, aggregate_id,
       aggregate_version, occurred_at, payload)
     VALUES (gen_random_uuid(), gen_random_uuid(), 'audit', 'AuditRecorded', 1, $1, $1, 1, now(),
       '{"actorType":"system"}'::jsonb);`,
    [TENANT_A],
  );
  await record(TENANT_A, 'a.good', TENANT_A);

  for (let i = 0; i < 4; i += 1) await chainOnce(worker, newId, { maxAttempts: 2 });

  const ledger = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM audit_event WHERE tenant_id = $1;',
    [TENANT_A],
  );
  assert.equal(ledger.rows[0]?.n, 0, 'the good entry must NOT jump ahead of the blocked one');
  const last = await chainOnce(worker, newId, { maxAttempts: 2 });
  assert.ok(last.blocked > 0, 'the stall must be reported');
});

test('journal order is preserved even within a single millisecond', async () => {
  // Ordering by (occurred_at, id) was non-deterministic: entries written in one
  // transaction share a millisecond and the UUIDv7 tiebreak is random below it.
  await withTenant(app, TENANT_A, async (uow) => {
    for (let i = 1; i <= 8; i += 1) {
      await audit(uow, {
        actorType: 'system',
        actorId: 'system',
        action: `ordered.${i}`,
        resourceType: 'organization',
        resourceId: TENANT_A,
      });
    }
  });
  await chainOnce(worker, newId);

  const rows = await worker.query<{ action: string }>(
    'SELECT action FROM audit_event WHERE tenant_id = $1 ORDER BY sequence;',
    [TENANT_A],
  );
  assert.deepEqual(
    rows.rows.map((r) => r.action),
    ['ordered.1', 'ordered.2', 'ordered.3', 'ordered.4', 'ordered.5', 'ordered.6', 'ordered.7', 'ordered.8'],
  );
});

test('an empty chain verifies as intact — no records is not a break', async () => {
  const v = await verifyChain(worker, TENANT_A);
  assert.equal(v.intact, true);
  assert.equal(v.recordsChecked, 0);
});

// --- AC2: NFR-24 redaction --------------------------------------------------

test('AC2: no content values are stored — only hashes and field names', async () => {
  await withTenant(app, TENANT_A, async (uow) => {
    await audit(uow, {
      actorType: 'system',
      actorId: 'system',
      action: 'organization.renamed',
      resourceType: 'organization',
      resourceId: TENANT_A,
      beforeHash: hashContent({ name: 'Secret Corp' }),
      afterHash: hashContent({ name: 'Other Corp' }),
      changedFields: ['name'],
    });
  });
  await chainOnce(worker, newId);

  const row = await worker.query<Record<string, unknown>>(
    'SELECT * FROM audit_event WHERE tenant_id = $1;',
    [TENANT_A],
  );
  const serialised = JSON.stringify(row.rows[0]);
  assert.ok(!serialised.includes('Secret Corp'), 'a content VALUE reached the ledger');
  assert.ok(!serialised.includes('Other Corp'), 'a content VALUE reached the ledger');
  assert.match(serialised, /"changed_fields":\["name"\]/, 'field NAMES are recorded');
  assert.equal(row.rows[0]?.['evidence_preserved'], false);
  assert.equal(row.rows[0]?.['preserved_before'], null);
});

test('AC2: the ledger is tenant-isolated like every other table', async () => {
  await record(TENANT_A, 'a.one', TENANT_A);
  await chainOnce(worker, newId);
  const seen = await withTenant(app, TENANT_B, async (uow) => {
    const r = (await uow.client.query('SELECT count(*)::int AS n FROM audit_event;')) as {
      rows: Array<{ n: number }>;
    };
    return r.rows[0]?.n;
  });
  assert.equal(seen, 0);
});

// --- AD-18: the chain cannot FORK -------------------------------------------
//
// UNIQUE (tenant_id, sequence) from 0004 stops two writers claiming the same
// slot. It does not stop two records descending from the same predecessor,
// which is a different defect: the chain branches, and `verifyChain` only
// reports it whenever someone next thinks to verify. For an evidence ledger
// read eleven months later (UJ-4), that is the wrong moment to find out.
// 0008 makes it a write failure instead.

test('AD-18: two records cannot share a predecessor — a fork is refused at write time', async () => {
  await record(TENANT_A, 'a.one', TENANT_A);
  await record(TENANT_A, 'a.two', TENANT_A);
  await chainOnce(worker, newId);

  const head = await worker.query<{ id: string; sequence: string; previous_hash: string; record_hash: string }>(
    `SELECT id, sequence, previous_hash, record_hash FROM audit_event
      WHERE tenant_id = $1 ORDER BY sequence DESC LIMIT 1;`,
    [TENANT_A],
  );
  const tip = head.rows[0]!;

  // Plant the fork by hand, bypassing the chainer and its advisory lock
  // entirely — which is exactly the future writer R-07 was about. A second
  // record claiming the same predecessor as the tip is a branch.
  await assert.rejects(
    () =>
      owner.query(
        `INSERT INTO audit_event
           (id, tenant_id, sequence, previous_hash, record_hash, chain_version,
            occurred_at, actor_type, actor_id, action, resource_type, resource_id)
         VALUES ($1, $2::uuid, $3, $4, $5, 1, now(), 'system', 'system', 'forked', 'organization', $6::uuid);`,
        [newId(), TENANT_A, Number(tip.sequence) + 1, tip.previous_hash, 'f'.repeat(64), TENANT_A],
      ),
    /audit_event_single_successor|duplicate key/,
    'a second record descending from the same predecessor must be refused',
  );
});

test('AD-18: only ONE genesis record can exist per tenant', async () => {
  // Falls out of the same constraint: every tenant's first record uses
  // GENESIS_HASH as its predecessor, so a second genesis is a fork at the root.
  await record(TENANT_A, 'a.one', TENANT_A);
  await chainOnce(worker, newId);

  await assert.rejects(
    () =>
      owner.query(
        `INSERT INTO audit_event
           (id, tenant_id, sequence, previous_hash, record_hash, chain_version,
            occurred_at, actor_type, actor_id, action, resource_type, resource_id)
         VALUES ($1, $2::uuid, 99, $3, $4, 1, now(), 'system', 'system', 'second-genesis', 'organization', $5::uuid);`,
        [newId(), TENANT_A, '0'.repeat(64), 'e'.repeat(64), TENANT_A],
      ),
    /audit_event_single_successor|duplicate key/,
  );
});

test('AD-18: the constraint is PER TENANT — two tenants both start at genesis', async () => {
  // A global uniqueness constraint would have made the second tenant's first
  // record impossible. Worth asserting: it is the obvious way to get this wrong.
  await record(TENANT_A, 'a.one', TENANT_A);
  await record(TENANT_B, 'b.one', TENANT_B);
  await chainOnce(worker, newId);

  const counts = await worker.query<{ tenant_id: string; n: number }>(
    `SELECT tenant_id, count(*)::int AS n FROM audit_event
      WHERE tenant_id = ANY($1::uuid[]) AND previous_hash = $2 GROUP BY tenant_id;`,
    [[TENANT_A, TENANT_B], '0'.repeat(64)],
  );
  assert.equal(counts.rows.length, 2, 'both tenants must have their own genesis record');
  for (const row of counts.rows) assert.equal(row.n, 1);
});

test('AD-18: concurrent chainers produce one linear chain, not two', async () => {
  // The advisory lock means the loser skips the tenant rather than racing it.
  // Asserted rather than assumed: if the lock were ever dropped, this is the
  // test that fails, and it fails on the shape that matters — sequence
  // contiguity and predecessor linkage across the whole chain.
  for (const action of ['a.one', 'a.two', 'a.three', 'a.four', 'a.five']) {
    await record(TENANT_A, action, TENANT_A);
  }

  const second = new pg.Client({ connectionString: WORKER_URL });
  await second.connect();
  try {
    await Promise.all([chainOnce(worker, newId), chainOnce(second, newId)]);
  } finally {
    await second.end();
  }

  // Drain anything the loser skipped.
  await chainOnce(worker, newId);

  const rows = await worker.query<{ sequence: string; previous_hash: string; record_hash: string }>(
    `SELECT sequence, previous_hash, record_hash FROM audit_event
      WHERE tenant_id = $1 ORDER BY sequence;`,
    [TENANT_A],
  );
  assert.equal(rows.rows.length, 5, 'every record chained exactly once');

  let expectedPrevious = '0'.repeat(64);
  rows.rows.forEach((row, index) => {
    assert.equal(Number(row.sequence), index + 1, 'sequences are contiguous from 1');
    assert.equal(row.previous_hash, expectedPrevious, 'each record links to its predecessor');
    expectedPrevious = row.record_hash;
  });

  const verdict = await verifyChain(worker, TENANT_A);
  assert.equal(verdict.intact, true, JSON.stringify(verdict));
});
