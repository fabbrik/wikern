/**
 * The chainer — moves journalled audit entries into the append-only ledger,
 * assigning each a per-tenant sequence number and its predecessor's hash (AD-18).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * SERIALISATION IS NOT OPTIONAL
 *
 * A hash chain is inherently serial PER TENANT. Two chainers assigning sequence
 * numbers concurrently produce two records claiming the same predecessor: the
 * chain forks, and every verification from that point on fails forever.
 *
 * Guarded by a transaction-scoped advisory lock keyed by tenant — the same
 * pattern the dispatcher uses for aggregates. Chains are per tenant, so
 * cross-tenant concurrency is fully preserved.
 *
 * `UNIQUE (tenant_id, sequence)` is the backstop: it turns a lock bug into a
 * loud constraint violation rather than a silent fork nobody notices for months.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { CHAIN_VERSION, GENESIS_HASH, computeRecordHash, type HashableRecord } from './canonical.ts';
import type { Queryable } from './dispatcher.ts';
import { effectiveRetentionDays, retainedUntil } from './retention.ts';

/**
 * Advisory-lock namespace for chaining.
 *
 * The dispatcher locks on `aggregate_id` and the chainer on `tenant_id` using the
 * same hash function — and organization events use `aggregateId = tenantId`, so
 * the keys collided outright. `pg_try_advisory_xact_lock` fails rather than
 * blocks, so the symptom was starvation: each worker skipping work because the
 * other held "its" lock. Prefixing separates the two key spaces.
 */
const CHAIN_LOCK_PREFIX = 'audit-chain:';

class JournalEntryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalEntryError';
  }
}

export interface ChainerOptions {
  /** Tenants to attempt per pass. */
  readonly batchSize?: number;
  /** Journalled entries to chain per tenant per pass. */
  readonly perTenantLimit?: number;
  /** An entry reaching this many attempts blocks its tenant's chain until an operator intervenes. */
  readonly maxAttempts?: number;
}

export interface ChainResult {
  readonly chained: number;
  readonly tenantsProcessed: number;
  /** Entries that could not be parsed and were left unchained. */
  readonly rejected: number;
  /**
   * Tenants halted by an exhausted entry. Non-zero means that tenant's audit
   * chain is NOT advancing and an operator must intervene — Story 1.8 turns this
   * into an alert.
   */
  readonly blocked: number;
}

const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_PER_TENANT_LIMIT = 100;
const DEFAULT_MAX_ATTEMPTS = 5;

/** Tenants with journalled audit entries not yet in the ledger. Oldest first. */
const TENANTS_SQL = `
  SELECT tenant_id
  FROM outbox
  WHERE published_at IS NULL AND kind = 'audit' AND attempts < $1
  GROUP BY tenant_id
  ORDER BY min(journal_seq)
  LIMIT $2;
`;

/**
 * Journalled entries for one tenant, in the order they were WRITTEN.
 *
 * Ordered by `journal_seq`, not `(occurred_at, id)`: several entries written in
 * one transaction share a millisecond, and the UUIDv7 tiebreak is random below
 * that resolution — so the ledger could record them in an order they did not
 * happen in.
 *
 * NOT filtered by `attempts`, deliberately — same reasoning as the dispatcher.
 * Skipping an exhausted entry would let a later one take its place in the chain,
 * and the chain's order is the thing being attested.
 */
const ENTRIES_SQL = `
  SELECT id, tenant_id, occurred_at, payload, attempts
  FROM outbox
  WHERE tenant_id = $1 AND published_at IS NULL AND kind = 'audit'
  ORDER BY journal_seq
  LIMIT $2;
`;

const MARK_FAILED_SQL = `UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1;`;

/**
 * Current chain head.
 *
 * MAX(sequence), not a Postgres sequence generator: `nextval()` is not
 * transactional, so a rolled-back transaction consumes a number and leaves a
 * permanent gap — which the verifier correctly reports as tampering.
 */
const HEAD_SQL = `
  SELECT sequence, record_hash
  FROM audit_event
  WHERE tenant_id = $1
  ORDER BY sequence DESC
  LIMIT 1;
`;

const INSERT_SQL = `
  INSERT INTO audit_event (
    id, tenant_id, sequence, previous_hash, record_hash, chain_version,
    actor_type, actor_id, action, resource_type, resource_id, resource_version,
    occurred_at, before_hash, after_hash, preserved_before_hash, preserved_after_hash,
    changed_fields, correlation_id
  ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19);
`;

const MARK_CHAINED_SQL = `UPDATE outbox SET published_at = now() WHERE id = $1;`;

interface JournalRow {
  id: string;
  tenant_id: string;
  occurred_at: Date;
  payload: Record<string, string | number | boolean | null>;
  attempts: number;
}

function optionalStr(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

/**
 * Validate a journalled entry BEFORE it reaches the ledger.
 *
 * The ledger is append-only, so a malformed record is permanent and undeletable —
 * the guarantee that protects good records protects garbage exactly as well.
 * Defaulting missing fields to empty strings, as this once did, immortalised
 * whatever the producer got wrong. Unparseable entries stay unchained and
 * accumulate attempts instead, so they surface.
 */
function requireStr(payload: Record<string, unknown>, field: string): string {
  const value = payload[field];
  if (typeof value !== 'string' || value === '') {
    throw new JournalEntryError(
      `journalled audit entry is missing required field "${field}" — refusing to write it to an ` +
        `append-only ledger, where it could never be corrected or removed`,
    );
  }
  return value;
}

function optionalInt(payload: Record<string, unknown>, field: string): number | null {
  const value = payload[field];
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new JournalEntryError(`journalled audit entry field "${field}" must be an integer or null (got ${JSON.stringify(value)})`);
  }
  return value;
}

/**
 * Run one chaining pass. Safe to run concurrently in multiple processes.
 *
 * The caller supplies an RLS-bypassing connection (the worker role): the chainer
 * spans tenants by design.
 */
export async function chainOnce(
  client: Queryable,
  newId: () => string,
  options: ChainerOptions = {},
): Promise<ChainResult> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const perTenantLimit = options.perTenantLimit ?? DEFAULT_PER_TENANT_LIMIT;
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;

  const tenants = (await client.query(TENANTS_SQL, [maxAttempts, batchSize])) as {
    rows: Array<{ tenant_id: string }>;
  };

  let chained = 0;
  let tenantsProcessed = 0;
  let rejected = 0;
  let blocked = 0;

  for (const { tenant_id: tenantId } of tenants.rows) {
    await client.query('BEGIN');
    try {
      const lock = (await client.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS acquired;', [
        `${CHAIN_LOCK_PREFIX}${tenantId}`,
      ])) as { rows: Array<{ acquired: boolean }> };

      if (lock.rows[0]?.acquired !== true) {
        await client.query('ROLLBACK');
        continue;
      }

      // Resolved once per tenant per pass: it cannot change mid-transaction, and
      // reading it per record would be a query per row for no benefit.
      const retentionDays = await effectiveRetentionDays(client, tenantId);

      const head = (await client.query(HEAD_SQL, [tenantId])) as {
        rows: Array<{ sequence: string; record_hash: string }>;
      };
      let sequence = head.rows[0] === undefined ? 0 : Number(head.rows[0].sequence);
      let previousHash = head.rows[0]?.record_hash ?? GENESIS_HASH;

      const entries = (await client.query(ENTRIES_SQL, [tenantId, perTenantLimit])) as { rows: JournalRow[] };
      tenantsProcessed += 1;

      for (const row of entries.rows) {
        // An exhausted entry BLOCKS its tenant's chain. Skipping it would let a
        // later entry take its place in the sequence, and the order is precisely
        // what the chain attests to.
        if (row.attempts >= maxAttempts) {
          blocked += 1;
          break;
        }

        let record: HashableRecord;
        try {
          const p = row.payload;
          const changedFieldsRaw = optionalStr(p['changedFields']);
          record = {
            tenantId: row.tenant_id,
            sequence: sequence + 1,
            actorType: requireStr(p, 'actorType'),
            actorId: requireStr(p, 'actorId'),
            action: requireStr(p, 'action'),
            resourceType: requireStr(p, 'resourceType'),
            resourceId: requireStr(p, 'resourceId'),
            resourceVersion: optionalInt(p, 'resourceVersion'),
            occurredAt: row.occurred_at.toISOString(),
            beforeHash: optionalStr(p['beforeHash']),
            afterHash: optionalStr(p['afterHash']),
            changedFields: changedFieldsRaw === null ? [] : changedFieldsRaw.split(','),
            correlationId: optionalStr(p['correlationId']),
            evidencePreserved: false,
            preservedBeforeHash: null,
            preservedAfterHash: null,
          };
        } catch (error) {
          // Left unchained rather than immortalised. Breaks out for the same
          // reason an exhausted entry does: the next entry must not take this
          // one's place in the sequence.
          await client.query(MARK_FAILED_SQL, [row.id, (error as Error).message]);
          rejected += 1;
          break;
        }

        sequence += 1;
        const recordHash = computeRecordHash(previousHash, record);

        const ledgerId = newId();
        await client.query(INSERT_SQL, [
          ledgerId,
          record.tenantId,
          record.sequence,
          previousHash,
          recordHash,
          CHAIN_VERSION,
          record.actorType,
          record.actorId,
          record.action,
          record.resourceType,
          record.resourceId,
          record.resourceVersion,
          record.occurredAt,
          record.beforeHash,
          record.afterHash,
          record.preservedBeforeHash,
          record.preservedAfterHash,
          record.changedFields,
          record.correlationId,
        ]);

        // FR-228: retention is written in the SAME transaction as the record.
        // A ledger row committed without one would look unretained to the
        // deletion guard — protection that exists only sometimes is not
        // protection.
        await client.query(
          `INSERT INTO record_retention (tenant_id, record_type, record_id, retained_until)
           VALUES ($1, 'audit_event', $2, $3::timestamptz)
           ON CONFLICT (tenant_id, record_type, record_id)
           DO UPDATE SET retained_until = GREATEST(record_retention.retained_until, EXCLUDED.retained_until);`,
          [record.tenantId, ledgerId, retainedUntil(row.occurred_at, retentionDays).toISOString()],
        );

        // The ledger insert and the journal marking commit together: a crash
        // between them would otherwise re-chain the entry and fork the chain.
        await client.query(MARK_CHAINED_SQL, [row.id]);

        previousHash = recordHash;
        chained += 1;
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    }
  }

  return { chained, tenantsProcessed, rejected, blocked };
}
