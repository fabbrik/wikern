/**
 * Story 1.1 AC2 — "a dependency-cycle check runs in CI so a wanted write
 * back-edge fails the build rather than being discussed".
 *
 * A check that cannot fail is theatre. These tests plant real violations,
 * assert the check rejects them, and clean up afterwards.
 *
 * MUST RUN SERIALLY. `plant` writes real files into the shared repo tree and
 * `runCheck` scans that whole tree, so this file and route-contract-check.test.ts
 * contaminate each other's results if they run at the same time — one file's
 * planted violation appears in the other's output, and the failure looks like a
 * bug in the check rather than in the harness. `pnpm test` passes
 * --test-concurrency=1 for this reason. Anything invoking these files directly
 * must do the same.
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

async function plant(relPath: string, source: string): Promise<void> {
  const full = join(REPO_ROOT, relPath);
  await writeFile(full, source, 'utf8');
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

test('passes on the clean tree', async () => {
  const { code, out } = await runCheck();
  assert.equal(code, 0, out);
  assert.match(out, /Architecture check passed/);
});

test('AD-10: rejects a write-dependency edge that is not allowed', async () => {
  // audit is the only leaf — it may import no domain package.
  await plant('packages/audit/src/violation.ts', "import { MODULE_NAME } from '@wikern/knowledge';\nexport const x = MODULE_NAME;\n");
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /AD-10/);
  assert.match(out, /"audit" → "knowledge" is not an allowed write-dependency edge/);
});

test('AD-10: rejects a back-edge from a downstream module', async () => {
  await plant('packages/knowledge/src/violation.ts', "import { MODULE_NAME } from '@wikern/governance';\nexport const x = MODULE_NAME;\n");
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /"knowledge" → "governance" is not an allowed write-dependency edge/);
});

test('NFR-34: rejects process.env read outside the config module', async () => {
  await plant('packages/retrieval/src/violation.ts', "export const leaked = process.env['DATABASE_URL'];\n");
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /NFR-34/);
  assert.match(out, /configuration must be read only in packages\/shared\/src\/config\.ts/);
});

test('reports every violation in one run, not just the first', async () => {
  await plant('packages/audit/src/violation.ts', "import { MODULE_NAME } from '@wikern/knowledge';\nexport const x = MODULE_NAME;\n");
  await plant('packages/retrieval/src/violation.ts', "export const leaked = process.env['X'];\n");
  const { code, out } = await runCheck();
  assert.equal(code, 1);

  // Asserts that BOTH planted violations are reported, rather than an exact
  // total. The total is not a property of this test: planting audit → knowledge
  // also completes a cycle (knowledge legitimately depends on audit), so the
  // check correctly reports three problems, and it would report a different
  // number again the next time a real edge is added. Pinning the count made this
  // test fail for a reason unrelated to what it exists to prove — that reporting
  // does not stop at the first problem.
  assert.match(out, /\[AD-10\] packages\/audit\/src\/violation\.ts/);
  assert.match(out, /\[NFR-34\] packages\/retrieval\/src\/violation\.ts/);

  const total = Number(/(\d+) problem\(s\)/.exec(out)?.[1]);
  assert.ok(total >= 2, `expected at least 2 problems, got ${total}\n${out}`);
});

test('NFR-34: rejects process.env read in migrations/ (outside packages and apps)', async () => {
  // Regression: the check originally scanned only packages/*/src and apps/*/src,
  // so this violation passed silently while the README claimed otherwise.
  await plant('migrations/violation-probe.ts', "export const sneaky = process.env['DATABASE_URL'];\n");
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /NFR-34/);
  assert.match(out, /migrations\/violation-probe\.ts/);
});

test('NFR-34: rejects process.env read in tests/', async () => {
  await plant('tests/unit/violation-probe.ts', "export const sneaky = process.env['X'];\n");
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /tests\/unit\/violation-probe\.ts/);
});

test('AD-10: a type-only import is NOT a write-dependency', async () => {
  // AD-10 governs write-dependencies; `import type` erases at compile time.
  // Flagging it would produce false positives as soon as modules share types.
  await plant(
    'packages/audit/src/type-only.ts',
    "import type { DomainEvent } from '@wikern/knowledge';\nexport type Alias = DomainEvent;\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 0, out);
});

test('AD-10: a value import from the same module IS still rejected', async () => {
  // Guards the fix above from over-reaching into a blanket exemption.
  await plant('packages/audit/src/value-import.ts', "import { MODULE_NAME } from '@wikern/knowledge';\nexport const x = MODULE_NAME;\n");
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /not an allowed write-dependency edge/);
});

test('AD-5: rejects a migration table with no RLS at all', async () => {
  await plant('migrations/9001_probe.sql', 'CREATE TABLE probe_table (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);\n');
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /AD-5/);
  assert.match(out, /never gets ENABLE ROW LEVEL SECURITY/);
  assert.match(out, /has no RLS policy/);
});

test('AD-5: rejects a migration table missing FORCE ROW LEVEL SECURITY', async () => {
  // The subtlest of the four: ENABLE alone leaves the table owner — wikern_worker,
  // which creates every table — bypassing the policy.
  await plant(
    'migrations/9002_probe.sql',
    'CREATE TABLE probe_two (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);\n' +
      'ALTER TABLE probe_two ENABLE ROW LEVEL SECURITY;\n' +
      "CREATE POLICY tenant_isolation ON probe_two FOR ALL USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /never gets FORCE ROW LEVEL SECURITY/);
});

test('AD-5: rejects a migration table with no tenant_id column', async () => {
  await plant('migrations/9003_probe.sql', 'CREATE TABLE probe_three (id uuid PRIMARY KEY, name text);\n');
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /has no tenant_id column/);
});

test('AD-5: a commented-out CREATE TABLE is not treated as real DDL', async () => {
  await plant('migrations/9004_probe.sql', '-- CREATE TABLE ghost (id uuid);\nSELECT 1;\n');
  const { code, out } = await runCheck();
  assert.equal(code, 0, out);
});

test('AD-5: handles schema-qualified table names', async () => {
  // Regression: `CREATE TABLE public.foo` captured "public" as the table name,
  // so every downstream ENABLE/FORCE/POLICY lookup searched the wrong identifier.
  await plant(
    'migrations/9005_probe.sql',
    'CREATE TABLE public.probe_qualified (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);\n' +
      'ALTER TABLE public.probe_qualified ENABLE ROW LEVEL SECURITY;\n' +
      'ALTER TABLE public.probe_qualified FORCE ROW LEVEL SECURITY;\n' +
      "CREATE POLICY tenant_isolation ON public.probe_qualified FOR ALL USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 0, out);
});

test('AD-5: a schema-qualified table STILL fails when it is missing FORCE', async () => {
  await plant(
    'migrations/9006_probe.sql',
    'CREATE TABLE public.probe_q2 (id uuid PRIMARY KEY, tenant_id uuid NOT NULL);\n' +
      'ALTER TABLE public.probe_q2 ENABLE ROW LEVEL SECURITY;\n' +
      "CREATE POLICY tenant_isolation ON public.probe_q2 FOR ALL USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /probe_q2.*FORCE ROW LEVEL SECURITY/s);
});

test('importing @wikern/shared is always permitted', async () => {
  await plant('packages/audit/src/allowed.ts', "import { newId } from '@wikern/shared';\nexport const x = newId;\n");
  const { code } = await runCheck();
  assert.equal(code, 0);
});

// --- AD-5: the tenant context must be a bound parameter ---------------------
//
// The code already did this correctly and nothing asserted it, which means the
// next author to need a tenant context got no signal at all. These plant the
// two ways to get it wrong.

test('AD-5: rejects setting app.tenant_id with a literal SET statement', async () => {
  // SET cannot take a bound parameter, so reaching for it forces interpolation
  // of the one value that decides which tenant's data is visible.
  await plant(
    'packages/knowledge/src/violation.ts',
    "export async function scope(c: { query: Function }, id: string) {\n" +
      "  await c.query(`SET LOCAL app.tenant_id = '${id}'`);\n}\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /AD-5/);
  assert.match(out, /literal SET statement/);
});

test('AD-5: rejects a bare SET app.tenant_id too, not only SET LOCAL', async () => {
  await plant(
    'packages/knowledge/src/violation.ts',
    "export async function scope(c: { query: Function }, id: string) {\n" +
      "  await c.query('SET app.tenant_id = ' + id);\n}\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /AD-5/);
});

test('AD-5: rejects a set_config call built by interpolation', async () => {
  // The subtler mistake: the right function, the wrong way to pass the value.
  await plant(
    'packages/knowledge/src/violation.ts',
    "export async function scope(c: { query: Function }, id: string) {\n" +
      "  await c.query(`SELECT set_config('app.tenant_id', '${id}', true)`);\n}\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /AD-5/);
  assert.match(out, /interpolation or concatenation/);
});

test('AD-5: the correct parameterised form passes', async () => {
  // The rule must not fire on withTenant's own shape, or it would be turned off
  // within a week.
  await plant(
    'packages/knowledge/src/allowed.ts',
    "export async function scope(c: { query: Function }, id: string) {\n" +
      "  await c.query('SELECT set_config($1, $2, true)', ['app.tenant_id', id]);\n}\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 0, out);
});

// --- NFR-16 / NFR-18: credentials and dynamic SQL ---------------------------

test('NFR-16: rejects a hardcoded credential', async () => {
  await plant(
    'packages/knowledge/src/violation.ts',
    "export const config = { password: 'sup3rs3cret-value' };\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /NFR-16/);
  assert.match(out, /credential-shaped name/);
});

test('NFR-16: rejects a hardcoded api key under several spellings', async () => {
  for (const source of [
    "export const k = { api_key: 'abcdef123456789' };\n",
    "export const k = { clientSecret: 'abcdef123456789' };\n",
    "const ACCESS_KEY = 'AKIAIOSFODNN7EXAMPLE';\nexport { ACCESS_KEY };\n",
  ]) {
    await plant('packages/knowledge/src/violation.ts', source);
    const { code } = await runCheck();
    assert.equal(code, 1, source);
    await Promise.all(planted.splice(0).map((f) => unlink(f).catch(() => undefined)));
  }
});

test('NFR-16: reading a secret from configuration passes', async () => {
  // The rule must not fire on the sanctioned path, or it gets turned off.
  await plant(
    'packages/knowledge/src/allowed.ts',
    "import { readSecret } from '@wikern/shared';\n" +
      "export const get = (env: Record<string,string>) => readSecret(env, 'PROVIDER_API_KEY');\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 0, out);
});

test('NFR-18: rejects SQL built by template interpolation', async () => {
  await plant(
    'packages/knowledge/src/violation.ts',
    "export async function find(c: { query: Function }, name: string) {\n" +
      "  return c.query(`SELECT * FROM pages WHERE title = '${name}'`);\n}\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /NFR-18/);
  assert.match(out, /bound parameter/);
});

test('NFR-18: rejects SQL built by concatenation', async () => {
  await plant(
    'packages/knowledge/src/violation.ts',
    "export async function find(c: { query: Function }, name: string) {\n" +
      "  return c.query('SELECT * FROM pages WHERE title = ' + name);\n}\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 1);
  assert.match(out, /NFR-18/);
});

test('NFR-18: a parameterised query passes', async () => {
  await plant(
    'packages/knowledge/src/allowed.ts',
    "export async function find(c: { query: Function }, name: string) {\n" +
      "  return c.query('SELECT * FROM pages WHERE title = $1;', [name]);\n}\n",
  );
  const { code, out } = await runCheck();
  assert.equal(code, 0, out);
});
