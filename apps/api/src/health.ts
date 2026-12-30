/**
 * Health and readiness (FR-265) — Story 1.8.
 *
 * ── The distinction, and why it is not cosmetic ─────────────────────────────
 *
 * **Liveness** answers "is this process broken beyond recovery?" It must not
 * depend on anything external. A liveness probe that checks the database
 * restarts every API pod when the database blips — turning a recoverable
 * dependency outage into a full outage plus a thundering herd of cold starts.
 *
 * **Readiness** answers "should traffic be routed here right now?" It checks
 * dependencies, and failing it removes one instance from rotation while leaving
 * it running.
 *
 * Getting these the wrong way round is the single most common way an
 * availability target (NFR-10, 99.5%) is missed by the machinery meant to
 * protect it.
 *
 * ── Readiness fails while migrations are pending ────────────────────────────
 *
 * FR-265 names this explicitly, and it is the interesting requirement here.
 * During a rolling deploy, new code can be running against a database that has
 * not been migrated yet. Serving from that instance produces errors that look
 * like application bugs. Failing readiness holds it out of rotation until the
 * migration lands, so the deploy stalls visibly instead of failing obscurely.
 */

import { readdir } from 'node:fs/promises';
import type pg from 'pg';
import { dependencyFailures } from '@wikern/shared';

export type DependencyState = 'ok' | 'degraded' | 'unavailable';

export interface DependencyReport {
  readonly name: string;
  readonly state: DependencyState;
  /** Present only when the state is not 'ok'. Never carries driver internals. */
  readonly detail?: string;
}

export interface ReadinessReport {
  readonly ready: boolean;
  readonly dependencies: readonly DependencyReport[];
}

const MIGRATIONS_DIR = new URL('../../../migrations/', import.meta.url).pathname;

/**
 * Migration versions on disk, in order.
 *
 * Read from the filesystem rather than compiled in, because a compiled-in list
 * is one more thing to update in lockstep with a new migration — and the failure
 * mode of forgetting is a readiness check that reports ready while the schema is
 * behind, which is precisely what this exists to prevent.
 */
export async function expectedMigrations(dir = MIGRATIONS_DIR): Promise<string[]> {
  const files = await readdir(dir);
  return files
    .filter((f) => f.endsWith('.sql'))
    .map((f) => f.replace(/\.sql$/, ''))
    .sort();
}

/**
 * Migrations present on disk but not recorded as applied.
 *
 * Compares the SET, not the count: a count comparison reports ready when one
 * migration was applied and a different one was added, which is the confusing
 * case rather than the obvious one.
 */
export async function pendingMigrations(client: pg.Pool | pg.Client, dir = MIGRATIONS_DIR): Promise<string[]> {
  const expected = await expectedMigrations(dir);
  const result = (await client.query('SELECT version FROM schema_migrations;')) as {
    rows: Array<{ version: string }>;
  };
  const applied = new Set(result.rows.map((r) => r.version));
  return expected.filter((v) => !applied.has(v));
}

async function probe(name: string, check: () => Promise<void>): Promise<DependencyReport> {
  try {
    await check();
    return { name, state: 'ok' };
  } catch (error) {
    dependencyFailures.inc({ dependency: name });
    // The message is deliberately generic. A readiness endpoint is typically
    // unauthenticated, so a driver error would publish connection strings,
    // hostnames and schema details to anyone who asks.
    return { name, state: 'unavailable', detail: `${name} did not respond` };
  }
}

export interface HealthDeps {
  readonly pool: pg.Pool;
  /** Optional: absent while a store has no reachability check of its own. */
  readonly ping?: () => Promise<unknown>;
  readonly migrationsDir?: string;
}

/**
 * Readiness: dependency state plus pending migrations.
 *
 * Every probe runs even when an earlier one fails — an operator reading this
 * during an incident wants the whole picture, not the first problem. Same
 * reasoning as `loadConfig` reporting every configuration error at once.
 */
export async function checkReadiness(deps: HealthDeps): Promise<ReadinessReport> {
  const dependencies: DependencyReport[] = [];

  dependencies.push(
    await probe('postgres', async () => {
      await deps.pool.query('SELECT 1;');
    }),
  );

  if (deps.ping !== undefined) {
    dependencies.push(await probe('valkey', async () => void (await deps.ping!())));
  }

  // Only meaningful if the database answered at all.
  const postgresOk = dependencies.find((d) => d.name === 'postgres')?.state === 'ok';
  if (postgresOk) {
    try {
      const pending = await pendingMigrations(deps.pool, deps.migrationsDir);
      dependencies.push(
        pending.length === 0
          ? { name: 'migrations', state: 'ok' }
          : {
              name: 'migrations',
              state: 'unavailable',
              // Version identifiers are not sensitive and are exactly what an
              // operator needs to unblock a stalled deploy.
              detail: `${pending.length} migration(s) pending: ${pending.join(', ')}`,
            },
      );
    } catch {
      dependencies.push({ name: 'migrations', state: 'unavailable', detail: 'migration state unreadable' });
    }
  } else {
    dependencies.push({ name: 'migrations', state: 'unavailable', detail: 'database unavailable' });
  }

  return { ready: dependencies.every((d) => d.state === 'ok'), dependencies };
}

/**
 * Liveness: is this process itself functioning?
 *
 * Intentionally checks NOTHING external. See the header comment — a liveness
 * probe that touches the database converts a dependency blip into a restart
 * storm.
 */
export function checkLiveness(): { readonly status: 'ok'; readonly uptimeSeconds: number } {
  return { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) };
}
