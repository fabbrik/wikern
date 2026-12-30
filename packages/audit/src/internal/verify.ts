/**
 * Chain verification (AD-18).
 *
 * Walks a tenant's chain from genesis and reports the FIRST break, distinguishing
 * the three ways a chain can be wrong. Distinguishing them matters: they have
 * different causes and different responses.
 *
 *   sequence-gap        — a record is missing. Deletion, or a non-transactional
 *                         sequence generator leaving a hole.
 *   predecessor-mismatch— a record does not point at its actual predecessor.
 *                         Insertion, reordering, or a forked chain from
 *                         concurrent chainers.
 *   record-hash-mismatch— a record's own contents no longer produce its stored
 *                         hash. The record was modified in place.
 *
 * This is the INTERNAL verifier. FR-229's exportable artifact that lets a third
 * party verify without trusting wikern is V1 — and is the thing that makes the
 * evidence claim meaningful to an auditor, since this function runs on the
 * operator's own infrastructure.
 */

import { CHAIN_VERSION, GENESIS_HASH, computeRecordHash, type HashableRecord } from './canonical.ts';
import type { Queryable } from './dispatcher.ts';

export type ChainBreakKind = 'sequence-gap' | 'predecessor-mismatch' | 'record-hash-mismatch' | 'unknown-chain-version';

export interface ChainBreak {
  readonly kind: ChainBreakKind;
  readonly atSequence: number;
  readonly detail: string;
}

export interface VerifyResult {
  readonly tenantId: string;
  readonly recordsChecked: number;
  readonly intact: boolean;
  /** The FIRST break found. Later records are not reported: after a break everything downstream is suspect. */
  readonly firstBreak?: ChainBreak;
}

const CHAIN_SQL = `
  SELECT sequence, previous_hash, record_hash, chain_version,
         actor_type, actor_id, action, resource_type, resource_id, resource_version,
         occurred_at, before_hash, after_hash, preserved_before_hash, preserved_after_hash,
         changed_fields, correlation_id, evidence_preserved
  FROM audit_event
  WHERE tenant_id = $1
  ORDER BY sequence;
`;

interface LedgerRow {
  sequence: string;
  previous_hash: string;
  record_hash: string;
  chain_version: number;
  actor_type: string;
  actor_id: string;
  action: string;
  resource_type: string;
  resource_id: string;
  resource_version: string | null;
  occurred_at: Date;
  before_hash: string | null;
  after_hash: string | null;
  preserved_before_hash: string | null;
  preserved_after_hash: string | null;
  changed_fields: string[];
  correlation_id: string | null;
  evidence_preserved: boolean;
}

export async function verifyChain(client: Queryable, tenantId: string): Promise<VerifyResult> {
  const result = (await client.query(CHAIN_SQL, [tenantId])) as { rows: LedgerRow[] };

  let expectedSequence = 1;
  let expectedPrevious = GENESIS_HASH;
  let checked = 0;

  for (const row of result.rows) {
    const sequence = Number(row.sequence);

    if (sequence !== expectedSequence) {
      return {
        tenantId,
        recordsChecked: checked,
        intact: false,
        firstBreak: {
          kind: 'sequence-gap',
          atSequence: expectedSequence,
          detail: `expected sequence ${expectedSequence}, found ${sequence} — ${sequence - expectedSequence} record(s) missing`,
        },
      };
    }

    if (row.chain_version !== CHAIN_VERSION) {
      return {
        tenantId,
        recordsChecked: checked,
        intact: false,
        firstBreak: {
          kind: 'unknown-chain-version',
          atSequence: sequence,
          detail: `record declares chain_version ${row.chain_version}; this build verifies ${CHAIN_VERSION}. Rejecting rather than verifying against the wrong field set.`,
        },
      };
    }

    if (row.previous_hash !== expectedPrevious) {
      return {
        tenantId,
        recordsChecked: checked,
        intact: false,
        firstBreak: {
          kind: 'predecessor-mismatch',
          atSequence: sequence,
          detail: `record points at predecessor ${row.previous_hash.slice(0, 12)}… but the actual predecessor hashes to ${expectedPrevious.slice(0, 12)}…`,
        },
      };
    }

    const record: HashableRecord = {
      tenantId,
      sequence,
      actorType: row.actor_type,
      actorId: row.actor_id,
      action: row.action,
      resourceType: row.resource_type,
      resourceId: row.resource_id,
      resourceVersion: row.resource_version === null ? null : Number(row.resource_version),
      occurredAt: row.occurred_at.toISOString(),
      beforeHash: row.before_hash,
      afterHash: row.after_hash,
      changedFields: row.changed_fields,
      correlationId: row.correlation_id,
      evidencePreserved: row.evidence_preserved,
      preservedBeforeHash: row.preserved_before_hash,
      preservedAfterHash: row.preserved_after_hash,
    };

    const recomputed = computeRecordHash(row.previous_hash, record);
    if (recomputed !== row.record_hash) {
      return {
        tenantId,
        recordsChecked: checked,
        intact: false,
        firstBreak: {
          kind: 'record-hash-mismatch',
          atSequence: sequence,
          detail: `stored hash ${row.record_hash.slice(0, 12)}… does not match recomputed ${recomputed.slice(0, 12)}… — this record was modified after it was written`,
        },
      };
    }

    expectedPrevious = row.record_hash;
    expectedSequence += 1;
    checked += 1;
  }

  return { tenantId, recordsChecked: checked, intact: true };
}
