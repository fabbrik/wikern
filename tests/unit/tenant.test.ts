/**
 * Story 1.2 Task 1 — the tenant context helper.
 *
 * The behaviour under test is not "does it run SQL" but "does it make the
 * session-scoped mistake impossible". These tests assert the transaction
 * discipline and the parameterisation, because those are what stand between a
 * pooled connection and a cross-tenant breach.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withTenant, TenantContextError, TENANT_GUC } from '../../packages/shared/src/tenant.ts';

class FakeClient {
  readonly calls: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
  failOn?: string;
  async query(sql: string, values?: readonly unknown[]): Promise<unknown> {
    this.calls.push({ sql, values });
    if (this.failOn !== undefined && sql.includes(this.failOn)) throw new Error('boom');
    return { rows: [] };
  }
  get sqlSeen(): string[] {
    return this.calls.map((c) => c.sql);
  }
}

const TENANT = '018f3a1c-7b2e-7c4d-9a1b-2c3d4e5f6a7b';

test('opens a transaction — SET LOCAL outside one is a silent no-op', async () => {
  const client = new FakeClient();
  await withTenant(client, TENANT, async () => 'ok');
  assert.equal(client.sqlSeen[0], 'BEGIN');
  assert.ok(client.sqlSeen.at(-1)?.includes('COMMIT'));
});

test('sets the context transaction-locally via set_config(..., true)', async () => {
  const client = new FakeClient();
  await withTenant(client, TENANT, async () => 'ok');
  const setCall = client.calls.find((c) => c.sql.includes('set_config'));
  assert.ok(setCall, 'set_config was never called');
  assert.deepEqual(setCall.values, [TENANT_GUC, TENANT]);
  // The third argument must be the literal `true` (is_local). Session-scoped
  // `SET` would leak the tenant to the next request on a pooled connection.
  assert.match(setCall.sql, /set_config\(\$1,\s*\$2,\s*true\)/);
});

test('never interpolates the tenant id into SQL text', async () => {
  const client = new FakeClient();
  await withTenant(client, TENANT, async () => 'ok');
  for (const sql of client.sqlSeen) {
    assert.ok(!sql.includes(TENANT), `tenant id was interpolated into SQL: ${sql}`);
  }
});

test('rolls back when the callback throws, clearing the context', async () => {
  const client = new FakeClient();
  await assert.rejects(
    () =>
      withTenant(client, TENANT, async () => {
        throw new Error('callback failed');
      }),
    /callback failed/,
  );
  assert.ok(client.sqlSeen.includes('ROLLBACK'));
  assert.ok(!client.sqlSeen.includes('COMMIT'));
});

test('returns the callback result', async () => {
  const client = new FakeClient();
  assert.equal(await withTenant(client, TENANT, async () => 42), 42);
});

test('rejects a malformed tenant id before it reaches SQL', async () => {
  const client = new FakeClient();
  await assert.rejects(() => withTenant(client, "not-a-uuid'; DROP TABLE organizations; --", async () => 1), TenantContextError);
  assert.equal(client.calls.length, 0, 'no SQL should be issued for an invalid tenant id');
});

test('rejects a NESTED scope on the same connection', async () => {
  // Regression: the inner COMMIT closed the OUTER transaction, silently dropping
  // its tenant context. Reads then failed closed (looking like a bug) and writes
  // executed outside the transaction the caller believed they were in.
  const client = new FakeClient();
  await assert.rejects(
    () => withTenant(client, TENANT, async () => withTenant(client, TENANT, async () => 1)),
    (error: unknown) => {
      assert.ok(error instanceof TenantContextError);
      assert.match(error.message, /already active/);
      return true;
    },
  );
});

test('a scope can be reopened after the previous one completes', async () => {
  const client = new FakeClient();
  await withTenant(client, TENANT, async () => 1);
  assert.equal(await withTenant(client, TENANT, async () => 2), 2);
});

test('the active marker is cleared even when the callback throws', async () => {
  const client = new FakeClient();
  await assert.rejects(() => withTenant(client, TENANT, async () => { throw new Error('x'); }));
  assert.equal(await withTenant(client, TENANT, async () => 'reusable'), 'reusable');
});

test('given a POOL: checks out one connection, passes it to fn, and releases it', async () => {
  // A pool assigns a connection per query. Without a dedicated checkout, BEGIN,
  // set_config, the query and COMMIT could land on four different connections.
  const checkedOut = new FakeClient() as FakeClient & { release: (e?: unknown) => void };
  let released = false;
  checkedOut.release = () => { released = true; };
  const pool = {
    idleCount: 1,
    totalCount: 1,
    connect: async () => checkedOut,
  };

  let received: unknown;
  await withTenant(pool, TENANT, async (uow) => {
    received = uow.client;
    return 1;
  });

  assert.equal(received, checkedOut, 'uow.client must be the checked-out connection, not the pool');
  assert.equal(checkedOut.sqlSeen[0], 'BEGIN', 'the transaction must run on the checked-out connection');
  assert.ok(released, 'the connection must be released');
});

test('given a POOL: the connection is released even when the work throws', async () => {
  const checkedOut = new FakeClient() as FakeClient & { release: (e?: unknown) => void };
  let released = false;
  checkedOut.release = () => { released = true; };
  const pool = { idleCount: 1, totalCount: 1, connect: async () => checkedOut };
  await assert.rejects(() => withTenant(pool, TENANT, async () => { throw new Error('boom'); }));
  assert.ok(released, 'a throwing unit of work must not leak a pooled connection');
  assert.ok(checkedOut.sqlSeen.includes('ROLLBACK'));
});

test('rejects an empty tenant id', async () => {
  const client = new FakeClient();
  await assert.rejects(() => withTenant(client, '', async () => 1), TenantContextError);
  assert.equal(client.calls.length, 0);
});

test('the unit of work carries the tenant id alongside the connection', async () => {
  // emit() and every repository take a UnitOfWork rather than a bare client, so
  // calling them outside a transaction is a TYPE error rather than a runtime one.
  const client = new FakeClient();
  const seen = await withTenant(client, TENANT, async (uow) => uow);
  assert.equal(seen.tenantId, TENANT);
  assert.equal(seen.client, client);
});
