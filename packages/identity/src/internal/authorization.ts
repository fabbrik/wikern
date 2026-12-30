/**
 * Tenant authorization epoch (ADR 0003).
 *
 * One monotonic counter per tenant, bumped in the same transaction as every
 * permission-affecting mutation. The row is created lazily here so identity
 * never depends on another package seeding it.
 */

import type { UnitOfWork } from '@wikern/shared';

interface EpochRow {
  epoch: string | number;
}

export async function getAuthorizationEpoch(uow: UnitOfWork): Promise<number> {
  const result = (await uow.client.query(
    'SELECT epoch FROM authorization_epoch WHERE tenant_id = $1;',
    [uow.tenantId],
  )) as { rows: EpochRow[] };
  const row = result.rows[0];
  return row === undefined ? 0 : Number(row.epoch);
}

export async function bumpAuthorizationEpoch(uow: UnitOfWork): Promise<number> {
  await uow.client.query(
    `INSERT INTO authorization_epoch (tenant_id, epoch)
     VALUES ($1, 0)
     ON CONFLICT (tenant_id) DO NOTHING;`,
    [uow.tenantId],
  );
  const result = (await uow.client.query(
    `UPDATE authorization_epoch
     SET epoch = epoch + 1, updated_at = now()
     WHERE tenant_id = $1
     RETURNING epoch;`,
    [uow.tenantId],
  )) as { rows: EpochRow[] };
  const row = result.rows[0];
  if (row === undefined) throw new Error('authorization epoch update returned no row');
  return Number(row.epoch);
}
