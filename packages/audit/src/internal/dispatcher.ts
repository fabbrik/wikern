/**
 * Outbox dispatcher (AD-25) — publishes committed events, at-least-once.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE ORDERING HAZARD
 *
 * AD-24 requires events ordered PER AGGREGATE. The obvious implementation claims
 * a batch of rows with `FOR UPDATE SKIP LOCKED` — and that is exactly what breaks
 * ordering: two dispatchers can claim `v1` and `v2` of the same aggregate
 * concurrently, and nothing guarantees `v1` is handled first. A projection then
 * rebuilds from `v2` and a late `v1` overwrites it.
 *
 * Strategy chosen: CLAIM BY AGGREGATE, not by row.
 *
 *   1. Take a transaction-scoped advisory lock keyed by `aggregate_id`.
 *      `pg_try_advisory_xact_lock` — never blocks, released on commit or crash.
 *   2. Holding it, process every unpublished row for that aggregate in
 *      `aggregate_version` order, inside the same transaction.
 *
 * Result: strict order within an aggregate, full concurrency across aggregates.
 * The rejected alternative — a single-flight dispatcher behind one advisory lock —
 * is obviously correct but caps throughput at one worker.
 *
 * AD-24's version fencing on the projection side is a SECOND line of defence,
 * not a substitute for ordering here.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { parseEnvelope, UnknownEnvelopeVersionError, type DomainEvent, type TransactionScope } from '@wikern/shared';

export interface Queryable {
  query(sql: string, values?: readonly unknown[]): Promise<unknown>;
}

/**
 * A consumer is invoked once per event. Delivery is at-least-once, so it must be
 * idempotent — pass `tx` to `oncePerEvent` to get that for free.
 *
 * `tx` is the dispatcher's own transaction: the consumer's work, its idempotency
 * claim, and the `published_at` marking all commit together or not at all.
 */
export type Consumer = (event: DomainEvent, tx: TransactionScope) => Promise<void>;

export interface DispatcherOptions {
  /** A row reaching this many attempts blocks its aggregate until an operator intervenes. */
  readonly maxAttempts?: number;
  /** Aggregates to attempt per pass. */
  readonly batchSize?: number;
}

interface OutboxRow {
  id: string;
  event_id: string;
  kind: string;
  type: string;
  version: number;
  tenant_id: string;
  aggregate_id: string;
  aggregate_version: string;
  occurred_at: Date;
  payload: Record<string, unknown>;
  attempts: number;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_BATCH_SIZE = 10;

/**
 * Candidate aggregates with work outstanding.
 *
 * The attempts filter belongs HERE and only here: an aggregate whose oldest
 * unpublished row is exhausted has no runnable work, so there is no point
 * claiming it. Ordered by the oldest outstanding row so the queue drains fairly
 * rather than repeatedly returning whichever aggregates the planner finds first.
 */
const CANDIDATES_SQL = `
  SELECT aggregate_id
  FROM outbox
  WHERE published_at IS NULL
    AND kind = 'event'
    AND attempts < $1
  GROUP BY aggregate_id
  ORDER BY min(occurred_at)
  LIMIT $2;
`;

/**
 * Every unpublished row for one aggregate, IN ORDER.
 *
 * DELIBERATELY NOT filtered by `attempts`. Filtering here was an ordering
 * violation: an exhausted row vanished from the result and the NEXT version
 * published in its place, which is precisely what claim-by-aggregate exists to
 * prevent. The loop stops at the first exhausted row instead, so a poisoned event
 * blocks its own aggregate and nothing overtakes it.
 */
const AGGREGATE_ROWS_SQL = `
  SELECT id, event_id, kind, type, version, tenant_id,
         aggregate_id, aggregate_version, occurred_at, payload, attempts
  FROM outbox
  WHERE aggregate_id = $1
    AND published_at IS NULL
    AND kind = 'event'
  ORDER BY aggregate_version, id;
`;

const MARK_PUBLISHED_SQL = `UPDATE outbox SET published_at = now() WHERE id = $1;`;
const MARK_FAILED_SQL = `UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1;`;

export interface DispatchResult {
  readonly published: number;
  readonly failed: number;
  /**
   * Aggregates halted by an exhausted row. Non-zero means events are NOT flowing
   * for those aggregates and an operator must intervene — Story 1.8 turns this
   * into an alert. Until then the stall is only visible in this return value,
   * which is a known gap recorded in the ADR.
   */
  readonly blocked: number;
  readonly aggregatesProcessed: number;
}

/**
 * Run one dispatch pass. Safe to run concurrently in multiple processes.
 *
 * The caller supplies a connection that BYPASSES RLS (the worker role): a
 * dispatcher must see every tenant.
 */
export async function dispatchOnce(
  client: Queryable,
  consumers: ReadonlyMap<string, Consumer>,
  options: DispatcherOptions = {},
): Promise<DispatchResult> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;

  const candidates = (await client.query(CANDIDATES_SQL, [maxAttempts, batchSize])) as {
    rows: Array<{ aggregate_id: string }>;
  };

  let published = 0;
  let failed = 0;
  let blocked = 0;
  let aggregatesProcessed = 0;

  for (const { aggregate_id: aggregateId } of candidates.rows) {
    await client.query('BEGIN');
    try {
      // Transaction-scoped, non-blocking. Another dispatcher holding this
      // aggregate means we skip it entirely rather than interleave with it.
      const lock = (await client.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired;', [
        aggregateId,
      ])) as { rows: Array<{ acquired: boolean }> };

      if (lock.rows[0]?.acquired !== true) {
        await client.query('ROLLBACK');
        continue;
      }

      const rows = (await client.query(AGGREGATE_ROWS_SQL, [aggregateId])) as { rows: OutboxRow[] };
      aggregatesProcessed += 1;

      for (const row of rows.rows) {
        // A row that has exhausted its attempts BLOCKS its aggregate. Skipping it
        // to reach the next version would deliver out of order — the exact defect
        // this dispatcher exists to prevent. ADR: block-and-alert, chosen over
        // dead-lettering because at MVP no consumer exists to justify the
        // ordering waiver, and blocking preserves the most future choice.
        // Reverse when: a consumer stalls past its freshness SLA, or a consumer
        // exists that is not an idempotent rebuild.
        if (row.attempts >= maxAttempts) {
          blocked += 1;
          break;
        }

        try {
          const event = parseEnvelope({
            eventId: row.event_id,
            type: row.type,
            version: row.version,
            tenantId: row.tenant_id,
            aggregateId: row.aggregate_id,
            aggregateVersion: Number(row.aggregate_version),
            occurredAt: row.occurred_at.toISOString(),
            payload: row.payload,
          });

          const consumer = consumers.get(event.type);
          // The dispatcher already holds an open transaction; hand it to the
          // consumer as a scope so its work commits atomically with the marking.
          if (consumer !== undefined) await consumer(event, { client } as TransactionScope);

          await client.query(MARK_PUBLISHED_SQL, [row.id]);
          published += 1;
        } catch (error) {
          // A failure STOPS this aggregate: publishing v2 after v1 failed would
          // deliver out of order, which is the whole thing this dispatcher exists
          // to prevent. Other aggregates are unaffected.
          const reason =
            error instanceof UnknownEnvelopeVersionError
              ? `unsupported envelope version ${error.received}`
              : (error as Error).message;
          await client.query(MARK_FAILED_SQL, [row.id, reason]);
          failed += 1;
          break;
        }
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }

  return { published, failed, blocked, aggregatesProcessed };
}
