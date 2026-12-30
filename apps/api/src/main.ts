/**
 * apps/api — HTTP surface.
 *
 * AD-6: this process loads config with role 'api', so it cannot obtain the
 * RLS-bypassing credential even if WORKER_DATABASE_URL is present — loadConfig
 * rejects that combination outright — and the startup assertion proves the
 * credential it DID receive is genuinely constrained.
 *
 * Health, readiness and metrics arrive with Story 1.8 and are wired below.
 */
import pg from 'pg';
// Named import, not default: iovalkey is CommonJS, so under `module: nodenext`
// the default binding resolves to the module namespace object rather than the
// class, and `new Valkey(...)` fails to typecheck. The package re-exports the
// same constructor as `Valkey`, which carries both the value and its type.
import { Valkey } from 'iovalkey';
import { loadConfig, ConfigError, assertCannotBypassRls, RlsAssertionError } from '@wikern/shared';
import { buildServer } from './server.ts';
import { checkLiveness, checkReadiness } from './health.ts';
import { registerOrganizationRoutes } from './routes/organizations.ts';
import { registerWikiRoutes } from './routes/wiki.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import {
  MemoryRateLimitStore,
  ValkeyRateLimitStore,
  degradeGracefully,
  setRateLimitStore,
} from './rate-limit.ts';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig('api');
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }

  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

  try {
    const client = await pool.connect();
    try {
      await assertCannotBypassRls(client);
    } finally {
      client.release();
    }
  } catch (error) {
    if (error instanceof RlsAssertionError) {
      console.error(error.message);
      await pool.end();
      process.exit(1);
    }
    throw error;
  }

  // FR-168: limit state lives in Valkey, where loss is harmless — a dropped
  // counter grants a fresh window, which over-permits briefly and never wrongly
  // rejects. `lazyConnect` plus the in-memory fallback means an unreachable
  // Valkey degrades the limiter instead of taking the API down with it: failing
  // closed here would turn a cache outage into a total outage, which is the
  // opposite of what a limiter is for.
  const valkey = new Valkey(config.valkeyUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  // An unhandled 'error' on the client would crash the process, which is the
  // exact outcome the fallback exists to avoid. Logged through console here
  // because the server's logger does not exist yet.
  valkey.on('error', (error: Error) => console.warn(`valkey unavailable, limiting degraded: ${error.message}`));
  await valkey.connect().catch(() => undefined);

  setRateLimitStore(degradeGracefully(new ValkeyRateLimitStore(valkey), new MemoryRateLimitStore()));

  const app = await buildServer(config, {
    liveness: checkLiveness,
    readiness: () => checkReadiness({ pool, ping: () => valkey.ping() }),
  });
  registerOrganizationRoutes(app, pool);
  registerWikiRoutes(app, pool);
  registerAuthRoutes(app, pool);
  await app.ready();

  const shutdown = async (): Promise<void> => {
    await app.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
    valkey.disconnect();
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  await app.listen({ port: config.port, host: '0.0.0.0' });
  app.log.info(
    { role: config.role, env: config.nodeEnv, port: config.port, rlsEnforced: true, allowHeaderTenant: config.allowHeaderTenant },
    'api listening',
  );
}

await main();
