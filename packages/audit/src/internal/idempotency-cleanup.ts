/**
 * Idempotency key expiry.
 *
 * The keys table had a comment claiming "keys expire; retention is short" and an
 * index to support it — but nothing expired them. A comment describing behaviour
 * that does not exist is worse than no comment: it stops the next reader from
 * noticing the gap.
 *
 * Retention is deliberately short and the records are NON-EVIDENTIARY: a stored
 * response is a retry convenience, not audit evidence, so this does not interact
 * with FR-228's audit floor. If a replayed response ever becomes evidence, that
 * changes and this must be revisited alongside Story 1.5.
 */

import type { Queryable } from './dispatcher.ts';

/** Keys older than this are deleted. Long enough for any realistic client retry. */
export const IDEMPOTENCY_RETENTION_HOURS = 24;

const DELETE_SQL = `
  DELETE FROM idempotency_key
  WHERE created_at < now() - ($1 || ' hours')::interval;
`;

/** Runs as the worker (RLS-bypassing): expiry spans tenants by design. */
export async function expireIdempotencyKeys(
  client: Queryable,
  retentionHours: number = IDEMPOTENCY_RETENTION_HOURS,
): Promise<number> {
  const result = (await client.query(DELETE_SQL, [String(retentionHours)])) as { rowCount?: number };
  return result.rowCount ?? 0;
}
