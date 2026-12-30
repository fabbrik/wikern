/**
 * Consumer idempotency (NFR-11).
 *
 * Delivery is at-least-once, so every consumer WILL see some events twice — after
 * a dispatcher crash between the handler succeeding and the row being marked
 * published, for instance. `oncePerEvent` makes the second delivery a no-op
 * instead of a duplicated side effect.
 *
 * The claim and the work share the caller's transaction, so a handler that throws
 * rolls back its claim too and the event is retried rather than silently lost.
 *
 * That sharing is REQUIRED, not advisory. It is enforced by taking a
 * `TransactionScope`, which only `withTenant`/`withTransaction` construct: outside
 * a transaction the claim would auto-commit, and a throwing handler would leave
 * the event permanently marked consumed but never processed. Silent event loss.
 */

import type { TransactionScope } from '@wikern/shared';

const CLAIM_SQL = `
  INSERT INTO outbox_consumption (event_id, consumer, tenant_id)
  VALUES ($1, $2, $3)
  ON CONFLICT (event_id, consumer) DO NOTHING
  RETURNING event_id;
`;

/**
 * Run `work` exactly once for this (event, consumer) pair.
 *
 * @returns `true` if the work ran, `false` if this delivery was a duplicate.
 */
export async function oncePerEvent(
  tx: TransactionScope,
  event: { eventId: string; tenantId: string },
  consumer: string,
  work: () => Promise<void>,
): Promise<boolean> {
  const claimed = (await tx.client.query(CLAIM_SQL, [event.eventId, consumer, event.tenantId])) as {
    rows: Array<{ event_id: string }>;
  };

  if (claimed.rows.length === 0) return false;

  await work();
  return true;
}
