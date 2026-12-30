/**
 * apps/web — Next.js 16 application.
 *
 * Story 1.1 creates the boundary and proves configuration validation only.
 * The Next.js app itself is scaffolded in Epic 2 Story 2.1 (design system) and
 * 2.2 (application shell), which are the first stories with a surface to render.
 *
 * WHEN NEXT.JS IS ADDED — leave `cacheComponents` off and add no `use cache`
 * directives. `use cache` auto-derives its cache key from the enclosing
 * function's arguments; a cached component reading permission-scoped data
 * without the effective permission set in its arguments produces a key that
 * ignores permissions entirely (FR-98 violated by accident). Story 0.7 builds
 * the cache inventory and Story 8.8 asserts over it.
 */
import pg from 'pg';
import { loadConfig, ConfigError, assertCannotBypassRls, RlsAssertionError } from '@wikern/shared';

try {
  const config = loadConfig('web');

  // AD-6, second half. config.ts already refuses to hand this process the worker
  // credential; this proves the credential it DID receive is genuinely
  // constrained, rather than trusting that the right string was supplied.
  const client = new pg.Client({ connectionString: config.databaseUrl });
  await client.connect();
  try {
    await assertCannotBypassRls(client);
  } finally {
    await client.end();
  }

  console.log(
    JSON.stringify({
      msg: 'web configuration valid',
      role: config.role,
      env: config.nodeEnv,
      rlsEnforced: true,

    }),
  );
} catch (error) {
  if (error instanceof ConfigError || error instanceof RlsAssertionError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}
