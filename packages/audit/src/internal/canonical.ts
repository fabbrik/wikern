/**
 * Canonical serialisation and record hashing for the audit chain (AD-18).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY CANONICALISATION, AND WHY IT IS THE TRAP
 *
 * `record_hash` covers a JSON encoding of the record's semantic fields. If that
 * encoding is not byte-stable, verification fails on records nobody touched.
 *
 * `JSON.stringify` serialises object keys in INSERTION order. Two semantically
 * identical records built by different code paths therefore hash differently.
 * The failure mode is nasty: everything passes on day one, and months later a
 * refactor that reorders an object literal invalidates history.
 *
 * This implements RFC 8785 (JSON Canonicalization Scheme): the I-JSON subset,
 * deterministic property sorting by UTF-16 code unit, and ECMAScript number
 * serialisation. Written rather than depended on — it is ~40 lines and far too
 * load-bearing to hand to a transitive dependency.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { createHash } from 'node:crypto';

/**
 * The first record of every tenant's chain uses this as `previous_hash`.
 *
 * A constant, never NULL: with NULL, "this is genesis" and "this record's
 * predecessor is corrupt or missing" are indistinguishable, and the verifier
 * cannot tell a legitimate chain start from a truncated one.
 */
export const GENESIS_HASH = '0'.repeat(64);

/**
 * Version of the hashing scheme — which fields feed the hash and how.
 *
 * Stored on every record. Changing the field set or the algorithm is a version
 * bump, never a silent change: without this, adding one column would invalidate
 * every historical record's hash with no way to tell why.
 *
 * Still 1: `preservedBeforeHash`/`preservedAfterHash` were added to the field set
 * during this story's own review, before any chain shipped. A bump would imply
 * chains exist under the earlier field set; none do.
 */
export const CHAIN_VERSION = 1;

export class CanonicalizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CanonicalizationError';
  }
}

export type CanonicalValue = string | number | boolean | null | CanonicalValue[] | { [key: string]: CanonicalValue };

/**
 * RFC 8785 canonical JSON.
 *
 * @throws {CanonicalizationError} on values outside I-JSON (NaN, Infinity,
 * undefined, functions) — silently coercing them would make the hash depend on
 * which code path produced the record.
 */
export function canonicalize(value: CanonicalValue): string {
  if (value === null) return 'null';

  if (typeof value === 'boolean') return value ? 'true' : 'false';

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new CanonicalizationError(`${value} is not representable in I-JSON (RFC 8785)`);
    }
    // JSON.stringify uses ECMAScript Number::toString, which is what JCS specifies.
    return JSON.stringify(value);
  }

  if (typeof value === 'string') return JSON.stringify(value);

  if (Array.isArray(value)) {
    return `[${value.map(canonicalize).join(',')}]`;
  }

  if (typeof value === 'object') {
    // JCS sorts properties by UTF-16 code unit, which is exactly what the
    // default Array#sort comparator does for strings.
    const keys = Object.keys(value).sort();
    const members = keys.map((key) => {
      const entry = value[key];
      if (entry === undefined) {
        throw new CanonicalizationError(`property "${key}" is undefined — not representable in I-JSON`);
      }
      return `${JSON.stringify(key)}:${canonicalize(entry)}`;
    });
    return `{${members.join(',')}}`;
  }

  throw new CanonicalizationError(`value of type ${typeof value} is not representable in I-JSON`);
}

/** The record fields that feed the hash. Adding one is a {@link CHAIN_VERSION} bump. */
export interface HashableRecord {
  readonly tenantId: string;
  readonly sequence: number;
  readonly actorType: string;
  readonly actorId: string;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly resourceVersion: number | null;
  readonly occurredAt: string;
  readonly beforeHash: string | null;
  readonly afterHash: string | null;
  readonly changedFields: readonly string[];
  readonly correlationId: string | null;
  readonly evidencePreserved: boolean;
  /**
   * Digests of inlined evidence content, when NFR-24's evidence-preservation
   * setting is on.
   *
   * These are in the hashed set deliberately. Without them, a record's inlined
   * content could be rewritten while the chain still verified as intact — a hole
   * in exactly the mechanism PRD §2.4 names as a defensible asset. Hashes rather
   * than the payloads themselves so the digest stays bounded regardless of
   * content size.
   */
  readonly preservedBeforeHash: string | null;
  readonly preservedAfterHash: string | null;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * `record_hash = SHA-256(previous_hash ‖ chain_version ‖ sequence ‖ canonical(record))`
 *
 * The predecessor hash is inside the digest, which is what makes the chain a
 * chain: altering any earlier record changes every later hash.
 */
export function computeRecordHash(previousHash: string, record: HashableRecord): string {
  const canonical = canonicalize({
    tenantId: record.tenantId,
    sequence: record.sequence,
    actorType: record.actorType,
    actorId: record.actorId,
    action: record.action,
    resourceType: record.resourceType,
    resourceId: record.resourceId,
    resourceVersion: record.resourceVersion,
    occurredAt: record.occurredAt,
    beforeHash: record.beforeHash,
    afterHash: record.afterHash,
    changedFields: [...record.changedFields],
    correlationId: record.correlationId,
    evidencePreserved: record.evidencePreserved,
    preservedBeforeHash: record.preservedBeforeHash,
    preservedAfterHash: record.preservedAfterHash,
  });

  return sha256Hex(`${previousHash}|${CHAIN_VERSION}|${record.sequence}|${canonical}`);
}

/**
 * Hash of a content snapshot, for `before_hash` / `after_hash`.
 *
 * NFR-24: the ledger stores content by reference and hash, NEVER by value. This
 * is what lets an auditor prove a given state produced this record without the
 * ledger becoming a copy of the content it audits — which would also place that
 * content outside FR-238's erasure boundary.
 */
export function hashContent(snapshot: CanonicalValue): string {
  return sha256Hex(canonicalize(snapshot));
}
