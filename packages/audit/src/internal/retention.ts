/**
 * Retention floor enforcement (FR-228).
 *
 * Three guarantees, each enforced where it cannot be bypassed:
 *
 *  1. Every ledger record gets a retention row **in the same transaction** as the
 *     record itself. A record without one would look unretained to the deletion
 *     guard.
 *  2. Retention only ever moves **up**. `GREATEST` makes lowering structurally
 *     impossible even when a caller passes a smaller value.
 *  3. Nothing may delete a record still inside its window. `deletable()` is the
 *     only sanctioned way to select expiry candidates, and a CI rule rejects raw
 *     `DELETE FROM audit_event` elsewhere.
 */

import { RETENTION_FLOOR_DAYS, RetentionFloorError, assertAtOrAboveFloor, audit, withTenant, type UnitOfWork } from '@wikern/shared';
import type { Queryable } from './dispatcher.ts';

export type RetainedRecordType = 'audit_event' | 'retrieval_decision';

const UPSERT_SQL = `
  INSERT INTO record_retention (tenant_id, record_type, record_id, retained_until)
  VALUES ($1, $2, $3, $4::timestamptz)
  ON CONFLICT (tenant_id, record_type, record_id)
  DO UPDATE SET retained_until = GREATEST(record_retention.retained_until, EXCLUDED.retained_until);
`;

const TENANT_DAYS_SQL = `
  SELECT retention_days FROM tenant_retention WHERE tenant_id = $1;
`;

/**
 * The effective retention for a tenant: their configured value, or the floor.
 *
 * Never returns below the floor — the database `CHECK` makes a lower stored value
 * impossible, and this `Math.max` means even a corrupted read cannot shorten
 * retention.
 */
export async function effectiveRetentionDays(client: Queryable, tenantId: string): Promise<number> {
  const result = (await client.query(TENANT_DAYS_SQL, [tenantId])) as {
    rows: Array<{ retention_days: number }>;
  };
  const configured = result.rows[0]?.retention_days ?? RETENTION_FLOOR_DAYS;
  return Math.max(configured, RETENTION_FLOOR_DAYS);
}

export function retainedUntil(from: Date, days: number): Date {
  const until = new Date(from.getTime());
  until.setUTCDate(until.getUTCDate() + days);
  return until;
}

/**
 * Record retention for a newly written record.
 *
 * Takes a {@link UnitOfWork}, so writing it in a different transaction from the
 * record it protects is a TYPE error. A record committed without its retention row
 * would be invisible to the deletion guard's protection.
 */
export async function recordRetention(
  uow: UnitOfWork,
  recordType: RetainedRecordType,
  recordId: string,
  occurredAt: Date,
  days: number,
): Promise<Date> {
  const until = retainedUntil(occurredAt, days);
  await uow.client.query(UPSERT_SQL, [uow.tenantId, recordType, recordId, until.toISOString()]);
  return until;
}

/**
 * FR-230: extend retention because a record was reused.
 *
 * "The originating record's retention extends to cover every request that reused
 * it." Nothing calls this yet — retrieval-decision records arrive in Story 7.3 —
 * but the mechanism exists and is tested, because retrofitting it would mean
 * discovering that the ledger's immutability blocks it.
 *
 * Raises only. `GREATEST` in the SQL means a smaller value is silently ignored
 * rather than shortening retention.
 */
export async function extendRetention(
  uow: UnitOfWork,
  recordType: RetainedRecordType,
  recordId: string,
  until: Date,
): Promise<void> {
  await uow.client.query(UPSERT_SQL, [uow.tenantId, recordType, recordId, until.toISOString()]);
}

/**
 * Set a tenant's retention, rejecting anything below the floor.
 *
 * AC2 requires the rejected attempt to be AUDITED — and that has a subtlety worth
 * stating: the rejection throws, so anything audited inside the caller's
 * transaction would roll back with it. An attempt to shorten evidence retention
 * is exactly the kind of event that must survive its own rejection, so it is
 * audited in a SEPARATE transaction before the error is raised.
 *
 * @throws {RetentionFloorError} for a value below the floor, after auditing.
 */
export async function setTenantRetention(
  client: Queryable,
  tenantId: string,
  days: number,
): Promise<void> {
  try {
    assertAtOrAboveFloor(days);
  } catch (error) {
    if (error instanceof RetentionFloorError) {
      // Own transaction: committed even though the caller's request fails.
      await withTenant(client, tenantId, async (uow) => {
        await audit(uow, {
          actorType: 'system',
          actorId: 'system',
          action: 'tenant.retention.rejected',
          resourceType: 'tenant_retention',
          resourceId: tenantId,
          changedFields: ['retention_days'],
        });
      });
    }
    throw error;
  }

  await withTenant(client, tenantId, async (uow) => {
    await applyTenantRetention(uow, days);
    await audit(uow, {
      actorType: 'system',
      actorId: 'system',
      action: 'tenant.retention.raised',
      resourceType: 'tenant_retention',
      resourceId: tenantId,
      changedFields: ['retention_days'],
    });
  });
}

/**
 * Raise a tenant's retention, extending EXISTING records too.
 *
 * A tenant raising their policy expects it to apply to what they already have;
 * applying it only to future records would silently mean "from now on", which is
 * not what an operator raising a retention policy asks for.
 */
export async function applyTenantRetention(uow: UnitOfWork, days: number): Promise<void> {
  await uow.client.query(
    `INSERT INTO tenant_retention (tenant_id, retention_days)
     VALUES ($1, $2)
     ON CONFLICT (tenant_id) DO UPDATE
       SET retention_days = GREATEST(tenant_retention.retention_days, EXCLUDED.retention_days),
           updated_at = now();`,
    [uow.tenantId, days],
  );

  // Extend what already exists. GREATEST guarantees this can only lengthen.
  await uow.client.query(
    `UPDATE record_retention
     SET retained_until = GREATEST(retained_until, created_at + ($2 || ' days')::interval)
     WHERE tenant_id = $1;`,
    [uow.tenantId, String(days)],
  );
}

/**
 * The ONLY sanctioned way to select records eligible for deletion.
 *
 * Keyed on `retained_until`, never on a caller passing "please respect retention"
 * — the same lesson as the FR-212 timing floor, which stopped depending on a flag
 * a route could forget and started keying on the authoritative value.
 *
 * NOTE: this story does not build a deletion job. FR-198's schedules are ENT.
 * The guard exists so that when one is built it cannot reach a retained record.
 */
export async function deletable(
  client: Queryable,
  recordType: RetainedRecordType,
  limit = 1000,
): Promise<Array<{ tenantId: string; recordId: string }>> {
  const result = (await client.query(
    `SELECT tenant_id, record_id
     FROM record_retention
     WHERE record_type = $1 AND retained_until <= now()
     ORDER BY retained_until
     LIMIT $2;`,
    [recordType, limit],
  )) as { rows: Array<{ tenant_id: string; record_id: string }> };

  return result.rows.map((r) => ({ tenantId: r.tenant_id, recordId: r.record_id }));
}

/**
 * Ledger rows with no retention row.
 *
 * Both are written in one transaction, so an orphan means a bug. Asserted rather
 * than assumed: a record missing its retention row would look unretained to
 * `deletable()` and be silently eligible for deletion.
 */
export async function retentionOrphans(client: Queryable): Promise<number> {
  const result = (await client.query(
    `SELECT count(*)::int AS n
     FROM audit_event a
     LEFT JOIN record_retention r
       ON r.tenant_id = a.tenant_id AND r.record_type = 'audit_event' AND r.record_id = a.id
     WHERE r.record_id IS NULL;`,
  )) as { rows: Array<{ n: number }> };
  return result.rows[0]?.n ?? 0;
}
