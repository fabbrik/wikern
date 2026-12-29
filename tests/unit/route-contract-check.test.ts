/**
 * Story 1.6 review — the CI backstop for FR-167.
 *
 * `registerEndpoint` derives a route from its contract, but nothing stopped a
 * future route being registered directly with `app.get(...)` and no contract at
 * all. The check must be proven to reject that, or it is decoration.
 *
 * MUST RUN SERIALLY — see the same note in architecture-check.test.ts. Both files
 * plant real files into the shared repo tree and run a whole-tree scan, so
 * concurrent execution makes each observe the other's fixtures. `pnpm test`
 * passes --test-concurrency=1.
 */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join } from 'node:path';

const run = promisify(execFile);
const REPO_ROOT = new URL('../../', import.meta.url).pathname;
const CHECK = join(REPO_ROOT, 'infrastructure/ci/check-architecture.ts');
const planted: string[] = [];

async function plant(rel: string, src: string): Promise<void> {
  const full = join(REPO_ROOT, rel);
  await writeFile(full, src, 'utf8');
  planted.push(full);
}

async function runCheck(): Promise<{ code: number; out: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [CHECK], { cwd: REPO_ROOT });
    return { code: 0, out: stdout + stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, out: (e.stdout ?? '') + (e.stderr ?? '') };
  }
}

afterEach(async () => {
  await Promise.all(planted.splice(0).map((f) => unlink(f).catch(() => undefined)));
});

test('passes on the current route set — every route goes through a contract', async () => {
  const { code, out } = await runCheck();
  assert.equal(code, 0, out);
});

test('FR-167: rejects a route registered directly with app.get', async () => {
  await plant('apps/api/src/rogue.ts', "export function r(app: { get: Function }) {\n  app.get('/rogue', async () => ({}));\n}\n");
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /FR-167/);
  assert.match(out, /registerEndpoint/);
});

test('FR-167: rejects a direct app.route as well', async () => {
  await plant('apps/api/src/rogue2.ts', "export function r(app: { route: Function }) {\n  app.route({ method: 'GET', url: '/x' });\n}\n");
  const { code } = await runCheck();
  assert.equal(code, 1);
});

test('FR-228: rejects a raw DELETE against the audit ledger', async () => {
  await plant(
    'packages/audit/src/rogue-delete.ts',
    "export async function purge(c: { query: Function }) {\n  await c.query('DELETE FROM audit_event WHERE tenant_id = $1;', ['x']);\n}\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /FR-228/);
  assert.match(out, /deletable\(\)/);
});

test('FR-228: rejects a raw DELETE against record_retention', async () => {
  await plant(
    'packages/audit/src/rogue-delete2.ts',
    "export async function purge(c: { query: Function }) {\n  await c.query('DELETE FROM record_retention;');\n}\n",
  );
  const { code } = await runCheck();
  assert.equal(code, 1);
});

test('FR-228: the idempotency sweep is NOT flagged — those records are non-evidentiary', async () => {
  // A stored response is a retry convenience, not audit evidence. Sweeping them
  // at 24 hours is correct and must not trip the retention guard.
  const { code, out } = await runCheck();
  assert.equal(code, 0, out);
  assert.ok(!out.includes('idempotency_key'), 'the idempotency sweep must not be flagged');
});

test('a route registration mentioned only in a COMMENT is not flagged', async () => {
  await plant('apps/api/src/commented.ts', "// historically this used app.get('/x', ...)\nexport const x = 1;\n");
  const { code, out } = await runCheck();
  assert.equal(code, 0, out);
});
