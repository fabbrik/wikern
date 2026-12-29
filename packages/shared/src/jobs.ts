/**
 * Transactional job enqueue (AD-13).
 *
 * pg-boss was chosen over Graphile Worker specifically because its enqueue can
 * join the caller's transaction: Graphile's JavaScript `addJob` uses its own pool
 * and is NOT in the caller's transaction, so a job would survive a rolled-back
 * write.
 *
 * pg-boss ships official adapters (`fromKnex`, `fromKysely`, `fromDrizzle`,
 * `fromPrisma`, `fromPglite`) but none for a raw `pg` client, which is what this
 * codebase uses — hence this three-line adapter.
 *
 * pg-boss's entire database contract is one method:
 *
 *   interface IDatabase { executeSql(text, values?): Promise<{ rows: any[] }> }
 *   interface ConnectionOptions { db?: IDatabase }
 *
 * Passing `{ db: txAdapter(uow) }` to `send()` runs the job insert on the caller's
 * connection, so it commits and rolls back with the write. WITHOUT it, pg-boss
 * uses its own pool and the job outlives a failed transaction — the exact bug
 * AD-13 exists to prevent.
 */

import type { UnitOfWork } from './tenant.ts';

/** pg-boss's `IDatabase`, restated so `pg-boss` stays out of this package's types. */
export interface PgBossDatabase {
  executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

/**
 * Adapt a unit of work into the database interface pg-boss accepts.
 *
 * Pass the result as `send(name, data, { db: txAdapter(uow) })`.
 */
export function txAdapter(uow: UnitOfWork): PgBossDatabase {
  return {
    executeSql: async (text: string, values?: unknown[]) =>
      (await uow.client.query(text, values)) as { rows: unknown[] },
  };
}
