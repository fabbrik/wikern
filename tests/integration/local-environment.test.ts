/**
 * Story 1.1 AC1 — the documented command brings up a working local environment.
 *
 * Asserts the stack an engineer actually depends on: Postgres 18 answering with
 * pgvector available, the AD-6 two-role split genuinely enforced by the
 * database, Valkey answering, and the object-storage bucket present.
 *
 * PREREQUISITE: the stack must be running (`pnpm dev`). This test does not start
 * it — a test that boots Docker is slow, flaky, and hides which layer broke.
 * CI starts the stack, waits for health, then runs this.
 *
 * Run with: pnpm test:integration
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const COMPOSE = ['compose', '-f', 'infrastructure/docker/docker-compose.yml'];
const REPO_ROOT = new URL('../../', import.meta.url).pathname;

async function docker(args: readonly string[]): Promise<string> {
  const { stdout } = await run('docker', [...args], { cwd: REPO_ROOT });
  return stdout.trim();
}

/** Run SQL as a given role and return the single scalar result. */
async function psql(role: string, sql: string): Promise<string> {
  return docker([
    ...COMPOSE,
    'exec',
    '-T',
    '-e',
    `PGPASSWORD=wikern_dev_only`,
    'postgres',
    'psql',
    '-U',
    role,
    '-d',
    'wikern',
    '-tAc',
    sql,
  ]);
}

before(async () => {
  try {
    await docker(['info']);
  } catch {
    assert.fail('Docker is not running. Start it, then `pnpm dev`, then re-run.');
  }
});

test('postgres is reachable and is version 18', async () => {
  const version = await psql('wikern_owner', 'SHOW server_version;');
  assert.match(version, /^18\./, `expected PostgreSQL 18, got ${version}`);
});

test('pgvector extension is installed', async () => {
  const installed = await psql('wikern_owner', "SELECT extversion FROM pg_extension WHERE extname = 'vector';");
  assert.notEqual(installed, '', 'the vector extension is not installed');
});

test('AD-6: both roles exist and are genuinely distinct', async () => {
  const app = await psql('wikern_owner', "SELECT rolbypassrls FROM pg_roles WHERE rolname = 'wikern_app';");
  const worker = await psql('wikern_owner', "SELECT rolbypassrls FROM pg_roles WHERE rolname = 'wikern_worker';");
  assert.equal(app, 'f', 'wikern_app MUST NOT be able to bypass RLS — it serves the request path');
  assert.equal(worker, 't', 'wikern_worker must be able to bypass RLS — it rebuilds projections across tenants');
});

test('AD-6: the request-path role is not a superuser', async () => {
  const superuser = await psql('wikern_owner', "SELECT rolsuper FROM pg_roles WHERE rolname = 'wikern_app';");
  assert.equal(superuser, 'f', 'wikern_app must not be a superuser — superusers bypass RLS implicitly');
});

test('the request-path role can connect and query', async () => {
  const answer = await psql('wikern_app', 'SELECT 1;');
  assert.equal(answer, '1');
});

test('schema_migrations table exists after migration', async () => {
  const exists = await psql('wikern_owner', "SELECT to_regclass('public.schema_migrations') IS NOT NULL;");
  assert.equal(exists, 't', 'run `pnpm db:migrate` — the baseline migration has not been applied');
});

test('AD-6 regression: a table created by the worker is readable by the request-path role', async () => {
  // ALTER DEFAULT PRIVILEGES without FOR ROLE applies only to objects created by
  // the role that executed it. Migrations run as wikern_worker, so without an
  // explicit FOR ROLE wikern_worker clause every migration-created table would be
  // unreadable by wikern_app — silently, until the first query in Story 1.2.
  await psql('wikern_worker', 'CREATE TABLE IF NOT EXISTS grant_probe (id int);');
  try {
    const answer = await psql('wikern_app', 'SELECT count(*) FROM grant_probe;');
    assert.equal(answer, '0', 'wikern_app cannot read a table created by wikern_worker');
  } finally {
    await psql('wikern_worker', 'DROP TABLE IF EXISTS grant_probe;');
  }
});

test('valkey answers PING', async () => {
  const pong = await docker([...COMPOSE, 'exec', '-T', 'valkey', 'valkey-cli', 'ping']);
  assert.equal(pong, 'PONG');
});

test('object storage bucket exists', async () => {
  // Checked on the server's own filesystem rather than via `mc ls`: the `local`
  // alias is configured in the minio-init container, not in the server, so an
  // `mc` call here would fail for a reason unrelated to whether the bucket exists.
  const out = await docker([...COMPOSE, 'exec', '-T', 'minio', 'ls', '/data']).catch(() => '');
  assert.match(out, /wikern-attachments/, 'the wikern-attachments bucket was not created');
});
