/**
 * Writing an audit entry (FR-151, AD-17).
 *
 * AD-17 resolves the apparent tension between "never let an operation proceed
 * unaudited" (NFR-40) and "an audit-store outage must not take the product down"
 * (NFR-10): the audit entry is written **in the same transaction as the
 * operation, via the outbox**, and chained asynchronously afterwards.
 *
 * So the outbox IS the write-ahead journal FR-237 asks for. There is no separate
 * file-based journal, because a second durability mechanism is a second thing to
 * get wrong — and the outbox is already in the same database and the same
 * transaction the write is holding.
 *
 * Fail-closed applies to THIS insert only. If it fails, the operation fails. If
 * the chainer is slow or stopped, writes continue unaffected and the ledger
 * catches up.
 *
 * NFR-24: content is referenced and hashed, never stored by value. `beforeHash`
 * and `afterHash` are digests; `changedFields` holds field NAMES only.
 */

import { type UnitOfWork } from './tenant.ts';
import { emit } from './outbox.ts';
import { assertDigest, assertFieldNames } from './content-by-reference.ts';

/** No principals exist until Story 2.3, so writes are attributed to the platform. */
export const SYSTEM_ACTOR_ID = 'system';

export type ActorType = 'system' | 'user' | 'agent' | 'service';

export interface AuditEntry {
  readonly actorType: ActorType;
  readonly actorId: string;
  /** Past-tense verb phrase, e.g. `organization.created`. */
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly resourceVersion?: number;
  /** Digest of the prior state. Absent for a creation. */
  readonly beforeHash?: string;
  /** Digest of the resulting state. Absent for a deletion. */
  readonly afterHash?: string;
  /** Field NAMES only — never values (NFR-24). */
  readonly changedFields?: readonly string[];
  readonly correlationId?: string;
}

/**
 * Record an audit entry in the caller's transaction.
 *
 * Requires a {@link UnitOfWork}, so an unaudited-by-accident write and a
 * non-transactional audit are both type errors rather than review findings.
 */
export async function audit(uow: UnitOfWork, entry: AuditEntry): Promise<void> {
  // NFR-24, checked on the VALUES rather than on the source. A hash field
  // holding a document body type-checks and reads correctly; only the value
  // gives it away, and by the time it reaches the ledger it is append-only and
  // retained for 400 days, so there is no removing it afterwards.
  assertDigest('beforeHash', entry.beforeHash);
  assertDigest('afterHash', entry.afterHash);
  assertFieldNames(entry.changedFields);

  await emit(uow, {
    kind: 'audit',
    // The audit stream is per tenant, so the tenant is the aggregate. Ordering
    // within it is what the chain's sequence numbers preserve.
    type: 'AuditRecorded',
    aggregateId: uow.tenantId,
    // The ledger assigns the authoritative sequence under a per-tenant lock;
    // this is only the envelope's required positive integer.
    aggregateVersion: 1,
    payload: {
      actorType: entry.actorType,
      actorId: entry.actorId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId: entry.resourceId,
      resourceVersion: entry.resourceVersion ?? null,
      beforeHash: entry.beforeHash ?? null,
      afterHash: entry.afterHash ?? null,
      // Joined because the envelope payload is scalars only (AD-21). Field names
      // are short identifiers, so the thin-payload bound is not at risk.
      changedFields: (entry.changedFields ?? []).join(','),
      correlationId: entry.correlationId ?? null,
    },
  });
}
