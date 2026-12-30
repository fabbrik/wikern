/**
 * Create (or ignore an existing) demo tenant and print its id.
 *
 * Usage: pnpm --filter @wikern/examples demo:seed [-- --tenant <uuid>]
 */
import { assertUuid, newTenantId, parseCliArgs, seedTenant } from './shared.ts';

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const tenantId =
    args['tenant'] === undefined ? newTenantId() : assertUuid('tenant', args['tenant']);
  await seedTenant(tenantId);
  console.log(JSON.stringify({ tenantId, seeded: true }));
}

try {
  await main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
