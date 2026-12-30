/**
 * The periodic storage meter (FR-156) — Story 1.9.
 *
 * `measureStorage` on its own is a function nobody calls, and a meter that is
 * never read measures nothing. This is the job that reads it.
 *
 * ── Runs in the WORKER, and must ────────────────────────────────────────────
 *
 * Measuring every tenant requires seeing every tenant's rows, which needs the
 * BYPASSRLS credential. AD-6 keeps that credential unreachable from request
 * paths, so this cannot run in the API — correctly. It is also the reason
 * `measureStorage` takes a plain client rather than a `UnitOfWork`: it is
 * deliberately cross-tenant, and the unit of work exists precisely to make
 * cross-tenant work impossible by accident.
 *
 * ── Writing the readings per tenant ─────────────────────────────────────────
 *
 * Each tenant's reading is written inside that tenant's own scope, so the RLS
 * policy on `usage_record` applies to the write. Measuring with the privileged
 * credential and then writing with it too would mean the one table nobody
 * checks is also the one table RLS never sees.
 *
 * ── A metering failure must never become a product failure ──────────────────
 *
 * `billing` is an AD-10 leaf. This job reports its errors and returns; it does
 * not throw into the worker loop, because a metering bug taking down the outbox
 * dispatcher would convert a revenue inconvenience into a customer outage —
 * exactly what the billing-service-fails runbook forbids.
 */

import { withTenant, type Queryable } from '@wikern/shared';
import { measureStorage, recordUsage } from './usage.ts';

export interface MeteringResult {
  readonly tenantsMeasured: number;
  readonly failures: number;
}

/**
 * Measure and record storage for every tenant.
 *
 * A failure for one tenant does not stop the others: partial metering is
 * strictly better than none, and the alternative is one malformed tenant
 * silently stopping billing for everybody.
 */
export async function meterStorageOnce(client: Queryable): Promise<MeteringResult> {
  let tenantsMeasured = 0;
  let failures = 0;

  const readings = await measureStorage(client);

  for (const reading of readings) {
    try {
      await withTenant(client, reading.tenantId, async (uow) => {
        await recordUsage(uow, { metric: 'storage_bytes', quantity: reading.bytes });
      });
      tenantsMeasured += 1;
    } catch {
      failures += 1;
    }
  }

  return { tenantsMeasured, failures };
}
