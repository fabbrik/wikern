/**
 * apps/worker — background jobs and the outbox dispatcher.
 *
 * AD-6: the ONLY process permitted the RLS-bypassing credential, on its own
 * connection pool.
 *
 * The RLS assertion in apps/api and apps/web is deliberately ABSENT here. The
 * worker is SUPPOSED to bypass row-level security — projection rebuilds and the
 * outbox dispatcher operate across tenants by design. Asserting it here would
 * fail correctly and for the wrong reason.
 */
import pg from 'pg';
import { PgBoss } from 'pg-boss';
import { loadConfig, ConfigError, newId } from '@wikern/shared';
import { dispatchOnce, chainOnce, expireIdempotencyKeys, type Consumer } from '@wikern/audit';
import { meterStorageOnce } from '@wikern/billing';

const DISPATCH_INTERVAL_MS = 1_000;
/** Expiry is cheap and time-based; running it every pass would be pointless churn. */
const EXPIRY_EVERY_N_PASSES = 300;

/**
 * Consumers register HERE, not inside `@wikern/audit`.
 *
 * AD-10 makes `audit` the only leaf — it imports no domain package. The
 * dispatcher therefore takes its consumers as an argument, and this composition
 * root is where the wiring happens. Projection consumers arrive in Epic 5.
 */
const consumers = new Map<string, Consumer>();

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
    console.error('WORKER_DATABASE_URL is required (AD-6).');
    process.exit(1);
  }

  // pg-boss owns and migrates its own schema at startup. That is a second
  // migration authority alongside migrations/ — harmless because the schemas are
  // disjoint, but recorded here so it is not a surprise when someone diffs the
  // database. It runs as wikern_worker, which holds CREATE.
  const boss = new PgBoss({ connectionString, schema: 'pgboss' });
  boss.on('error', (error: unknown) =>
    console.error(JSON.stringify({ msg: 'pg-boss error', error: String(error) })),
  );
  await boss.start();

  const pool = new pg.Pool({ connectionString, max: 4 });

  console.log(
    JSON.stringify({
      msg: 'worker started',
      role: config.role,
      env: config.nodeEnv,
      hasWorkerCredential: true,
      consumers: consumers.size,
    }),
  );

  let passes = 0;
  let stopping = false;
  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    await boss.stop({ graceful: true }).catch(() => undefined);
    await pool.end().catch(() => undefined);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  while (!stopping) {
    // Connection acquisition is INSIDE the guard: it is the likeliest failure
    // (a database blip) and, outside it, an unhandled rejection would terminate
    // the worker — defeating the catch that exists to keep it alive.
    let client: pg.PoolClient | undefined;
    try {
      client = await pool.connect();

      const result = await dispatchOnce(client, consumers);
      if (result.published > 0 || result.failed > 0 || result.blocked > 0) {
        console.log(JSON.stringify({ msg: 'outbox dispatched', ...result }));
      }

      // Chaining runs beside dispatch, not inside it: audit entries are journalled
      // in the writer's transaction and chained afterwards (AD-17), so chaining
      // latency never blocks a write.
      const chain = await chainOnce(client, newId);
      if (chain.chained > 0 || chain.rejected > 0 || chain.blocked > 0) {
        console.log(JSON.stringify({ msg: 'audit chained', ...chain }));
      }
      passes += 1;
      if (passes % EXPIRY_EVERY_N_PASSES === 0) {
        const expired = await expireIdempotencyKeys(client);
        if (expired > 0) console.log(JSON.stringify({ msg: 'idempotency keys expired', expired }));

        // FR-156: storage is a GAUGE, so re-reading it simply replaces the
        // day's value — running it often is harmless and running it rarely
        // loses nothing but freshness. It reads every tenant, so it needs the
        // BYPASSRLS credential and therefore can only live here (AD-6).
        //
        // Deliberately not allowed to throw into this loop: `billing` is an
        // AD-10 leaf, and a metering bug must not stop the outbox dispatcher.
        try {
          const metered = await meterStorageOnce(client);
          if (metered.failures > 0) {
            console.error(JSON.stringify({ msg: 'storage metering had failures', ...metered }));
          } else if (metered.tenantsMeasured > 0) {
            console.log(JSON.stringify({ msg: 'storage metered', ...metered }));
          }
        } catch (error) {
          console.error(JSON.stringify({ msg: 'storage metering failed', error: String(error) }));
        }
      }

      if (chain.rejected > 0 || chain.blocked > 0) {
        console.error(
          JSON.stringify({
            msg: 'audit chain NOT advancing for one or more tenants — entries rejected or blocked',
            rejected: chain.rejected,
            blocked: chain.blocked,
          }),
        );
      }
      if (result.blocked > 0) {
        console.error(
          JSON.stringify({
            msg: 'outbox aggregates BLOCKED by exhausted rows — events are not flowing for them',
            blocked: result.blocked,
          }),
        );
      }
    } catch (error) {
      console.error(JSON.stringify({ msg: 'dispatch pass failed', error: (error as Error).message }));
    } finally {
      client?.release();
    }
    await new Promise((resolve) => setTimeout(resolve, DISPATCH_INTERVAL_MS));
  }
}

await main();
