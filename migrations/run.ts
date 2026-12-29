/**
 * Forward-only migration runner.
 *
 * Runs as the RLS-bypassing worker role (AD-6) because migrations create and
 * alter tenant-scoped tables and must not themselves be filtered by RLS.
 *
 * Properties that matter:
 *  - Forward-only. A version already recorded in schema_migrations is skipped.
 *    Reversal is by compensating migration, never by editing a shipped file
 *    (NFR-35).
 *  - Each migration runs inside a transaction together with its insert into
 *    schema_migrations, so a failure leaves no half-applied version.
 *  - Idempotent overall: running twice is a no-op.
 *
 * Invoked by `pnpm db:migrate`, and automatically on `worker` container start.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { loadConfig, ConfigError } from '../packages/shared/src/config.ts';

const MIGRATIONS_DIR = new URL('.', import.meta.url).pathname;

/** Arbitrary but stable key so concurrent runners contend on the same lock. */
const MIGRATION_LOCK_ID = 4_891_027;
const BOOTSTRAP = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version    text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  );
`;

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig('worker');
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }

  const connectionString = config.workerDatabaseUrl;
  if (connectionString === undefined) {
    console.error('WORKER_DATABASE_URL is required to run migrations (AD-6).');
    process.exit(1);
  }

  const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  const client = new pg.Client({ connectionString });
  await client.connect();

  // Exit code is set rather than calling process.exit() inside the try block:
  // process.exit() would skip the finally and leave the connection open.
  let failed = false;

  try {
    // Session-level advisory lock. Two worker replicas starting together would
    // otherwise both attempt the same migration, and the loser would fail on the
    // schema_migrations primary key. The lock is released when the session ends,
    // including on crash.
    await client.query('SELECT pg_advisory_lock($1);', [MIGRATION_LOCK_ID]);

    await client.query(BOOTSTRAP);
    const { rows } = await client.query<{ version: string }>('SELECT version FROM schema_migrations;');
    const applied = new Set(rows.map((r) => r.version));

    let count = 0;
    for (const file of files) {
      const version = file.replace(/\.sql$/, '');
      if (applied.has(version)) {
        console.log(JSON.stringify({ msg: 'migration already applied, skipping', version }));
        continue;
      }

      const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
      if (sql.trim() === '') {
        console.error(`migration ${file} is empty`);
        failed = true;
        break;
      }

      // The migration and its bookkeeping commit together, or neither does.
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1);', [version]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        console.error(`migration ${file} failed: ${(error as Error).message}`);
        failed = true;
        break;
      }

      console.log(JSON.stringify({ msg: 'migration applied', version }));
      count += 1;
    }

    if (!failed) {
      console.log(JSON.stringify({ msg: 'migrations up to date', applied: count, total: files.length }));
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1);', [MIGRATION_LOCK_ID]).catch(() => undefined);
    await client.end();
  }

  if (failed) process.exitCode = 1;
}

await main();
