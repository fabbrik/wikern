/**
 * Story 1.2 — tenant isolation enforced by the database.
 *
 * These tests seed rows for TWO distinct tenants and assert each sees exactly
 * its own. A cross-tenant test that passes because both tenants have zero rows
 * proves nothing, so every assertion here is against a non-empty corpus.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`) and migrations applied.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withTenant, TENANT_GUC } from '../../packages/shared/src/tenant.ts';
import { assertCannotBypassRls, RlsAssertionError } from '../../packages/shared/src/rls-assertion.ts';

// Host is the compose service name: integration tests run inside the wikern
// network. Deliberately NOT read from process.env — the architecture check
// forbids that outside the config module, and this file is not the exception.
const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';

const TENANT_A = '018f3a1c-0000-7000-8000-00000000000a';
const TENANT_B = '018f3a1c-0000-7000-8000-00000000000b';

let app: pg.Client;
let worker: pg.Client;

before(async () => {
  app = new pg.Client({ connectionString: APP_URL });
  worker = new pg.Client({ connectionString: WORKER_URL });
  await app.connect();
  await worker.connect();

  // Seed as the worker, which bypasses RLS by design.
  await worker.query('DELETE FROM organizations WHERE tenant_id = ANY($1::uuid[]);', [[TENANT_A, TENANT_B]]);
  await worker.query(
    `INSERT INTO organizations (id, tenant_id, name) VALUES ($1, $1, 'Tenant A Org'), ($2, $2, 'Tenant B Org');`,
    [TENANT_A, TENANT_B],
  );
});

after(async () => {
  await worker.query('DELETE FROM organizations WHERE tenant_id = ANY($1::uuid[]);', [[TENANT_A, TENANT_B]]);
  await app.end();
  await worker.end();
});

test('AC4: tenant A sees its own row and only its own', async () => {
  const rows = await withTenant(app, TENANT_A, async () => {
    const r = await app.query<{ name: string }>('SELECT name FROM organizations;');
    return r.rows;
  });
  assert.equal(rows.length, 1, 'tenant A must see exactly one row — its own');
  assert.equal(rows[0]?.name, 'Tenant A Org');
});

test('AC4: tenant B sees its own row and only its own', async () => {
  const rows = await withTenant(app, TENANT_B, async () => {
    const r = await app.query<{ name: string }>('SELECT name FROM organizations;');
    return r.rows;
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.name, 'Tenant B Org');
});

test("AC4: reading another tenant's row BY DIRECT ID returns empty, not an error", async () => {
  const rows = await withTenant(app, TENANT_A, async () => {
    // Tenant A asks for tenant B's row by primary key. The row exists.
    const r = await app.query('SELECT * FROM organizations WHERE id = $1;', [TENANT_B]);
    return r.rows;
  });
  // Indistinguishable from absence: an empty result, NOT a raised error.
  assert.equal(rows.length, 0);
});

test('AC4: writing for another tenant is blocked by WITH CHECK', async () => {
  await assert.rejects(
    () =>
      withTenant(app, TENANT_A, async () => {
        // Without WITH CHECK on the policy this would succeed, letting a caller
        // insert rows for a tenant it cannot read.
        await app.query(`INSERT INTO organizations (id, tenant_id, name) VALUES ($1, $2, 'smuggled');`, [
          '018f3a1c-0000-7000-8000-0000000000ff',
          TENANT_B,
        ]);
      }),
    /row-level security/i,
  );
});

test('fails closed: no tenant context yields zero rows', async () => {
  await app.query('BEGIN');
  try {
    await app.query('SELECT set_config($1, NULL, true);', [TENANT_GUC]);
    const r = await app.query('SELECT count(*)::int AS n FROM organizations;');
    assert.equal(r.rows[0]?.n, 0, 'with no tenant context the policy must expose nothing');
  } finally {
    await app.query('ROLLBACK');
  }
});

test('fails closed: an empty-string tenant context yields zero rows, not an error', async () => {
  // Without NULLIF(..., '') the ::uuid cast raises, and a raised error is
  // distinguishable from an empty result — which would violate AC4.
  await app.query('BEGIN');
  try {
    await app.query('SELECT set_config($1, $2, true);', [TENANT_GUC, '']);
    const r = await app.query('SELECT count(*)::int AS n FROM organizations;');
    assert.equal(r.rows[0]?.n, 0);
  } finally {
    await app.query('ROLLBACK');
  }
});

test('the worker still sees every tenant — projection rebuilds depend on it', async () => {
  const r = await worker.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM organizations WHERE tenant_id = ANY($1::uuid[]);',
    [[TENANT_A, TENANT_B]],
  );
  assert.equal(r.rows[0]?.n, 2, 'BYPASSRLS must still bypass after FORCE ROW LEVEL SECURITY');
});

test('FORCE is effective: the table owner is subject to the policy', async () => {
  // wikern_worker owns the table (migrations create it) AND holds BYPASSRLS.
  // BYPASSRLS is the intended single bypass, so it must still see everything —
  // but the catalog must show FORCE is set, so ownership alone is never the route.
  const r = await worker.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
    'SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = $1;',
    ['organizations'],
  );
  assert.equal(r.rows[0]?.relrowsecurity, true, 'RLS is not enabled');
  assert.equal(r.rows[0]?.relforcerowsecurity, true, 'FORCE ROW LEVEL SECURITY is not set');
});

test('AC2: the startup assertion passes for the request-path role', async () => {
  await assertCannotBypassRls(app);
});

test('AC2: the startup assertion REJECTS a role that can bypass RLS', async () => {
  await assert.rejects(() => assertCannotBypassRls(worker), RlsAssertionError);
});

test('AC1: exactly one policy on the table, and it is tenant-only (AD-5)', async () => {
  const r = await worker.query<{ policyname: string; qual: string }>(
    'SELECT policyname, qual FROM pg_policies WHERE tablename = $1;',
    ['organizations'],
  );
  assert.equal(r.rows.length, 1, 'AD-5 requires a single tenant_id policy');
  assert.equal(r.rows[0]?.policyname, 'tenant_isolation');
  const qual = r.rows[0]?.qual ?? '';
  assert.match(qual, /tenant_id/);
  // No classification / ABAC / page-restriction logic belongs in the database.
  for (const forbidden of ['classification', 'confidentiality', 'restriction', 'role_id']) {
    assert.ok(!qual.includes(forbidden), `policy must not reference "${forbidden}" — that belongs in the Permission Service (AD-4)`);
  }
});
