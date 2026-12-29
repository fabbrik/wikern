/**
 * Story 1.4 Task 2 — canonical serialisation and record hashing (AD-18).
 *
 * The key-order test is the one that matters. Without RFC 8785, everything passes
 * on day one and a refactor that reorders an object literal silently invalidates
 * history months later.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalize,
  computeRecordHash,
  hashContent,
  CanonicalizationError,
  GENESIS_HASH,
  CHAIN_VERSION,
  type HashableRecord,
} from '../../packages/audit/src/internal/canonical.ts';

const record: HashableRecord = {
  tenantId: '018f3a1c-0000-7000-8000-00000000000a',
  sequence: 1,
  actorType: 'system',
  actorId: 'system',
  action: 'organization.created',
  resourceType: 'organization',
  resourceId: '018f3a1c-0000-7000-8000-00000000000a',
  resourceVersion: 1,
  occurredAt: '2026-08-04T12:00:00.000Z',
  beforeHash: null,
  afterHash: 'a'.repeat(64),
  changedFields: ['name'],
  correlationId: null,
  evidencePreserved: false,
  preservedBeforeHash: null,
  preservedAfterHash: null,
};

// --- RFC 8785 ---------------------------------------------------------------

test('key order does not change the canonical form — the whole point of JCS', () => {
  const a = canonicalize({ b: 1, a: 2, c: 3 });
  const b = canonicalize({ c: 3, a: 2, b: 1 });
  assert.equal(a, b);
  assert.equal(a, '{"a":2,"b":1,"c":3}');
});

test('key order does not change the record hash', () => {
  // Same record, built with the fields in a different order.
  const reordered = {
    preservedAfterHash: null,
    preservedBeforeHash: null,
    evidencePreserved: false,
    correlationId: null,
    changedFields: ['name'],
    afterHash: 'a'.repeat(64),
    beforeHash: null,
    occurredAt: '2026-08-04T12:00:00.000Z',
    resourceVersion: 1,
    resourceId: '018f3a1c-0000-7000-8000-00000000000a',
    resourceType: 'organization',
    action: 'organization.created',
    actorId: 'system',
    actorType: 'system',
    sequence: 1,
    tenantId: '018f3a1c-0000-7000-8000-00000000000a',
  } as HashableRecord;
  assert.equal(computeRecordHash(GENESIS_HASH, reordered), computeRecordHash(GENESIS_HASH, record));
});

test('nested objects are sorted too', () => {
  assert.equal(canonicalize({ z: { y: 1, x: 2 } }), '{"z":{"x":2,"y":1}}');
});

test('array order IS significant — arrays are ordered, objects are not', () => {
  assert.notEqual(canonicalize({ a: [1, 2] }), canonicalize({ a: [2, 1] }));
});

test('rejects values outside I-JSON rather than coercing them', () => {
  assert.throws(() => canonicalize({ a: Number.NaN }), CanonicalizationError);
  assert.throws(() => canonicalize({ a: Number.POSITIVE_INFINITY }), CanonicalizationError);
  assert.throws(() => canonicalize({ a: undefined as never }), CanonicalizationError);
});

// --- chaining ---------------------------------------------------------------

test('changing any field changes the hash', () => {
  const base = computeRecordHash(GENESIS_HASH, record);
  assert.notEqual(computeRecordHash(GENESIS_HASH, { ...record, action: 'organization.deleted' }), base);
  assert.notEqual(computeRecordHash(GENESIS_HASH, { ...record, sequence: 2 }), base);
  assert.notEqual(computeRecordHash(GENESIS_HASH, { ...record, changedFields: ['name', 'slug'] }), base);
});

test('changing the predecessor changes the hash — this is what makes it a chain', () => {
  assert.notEqual(computeRecordHash('b'.repeat(64), record), computeRecordHash(GENESIS_HASH, record));
});

test('the same record and predecessor always hash identically', () => {
  assert.equal(computeRecordHash(GENESIS_HASH, record), computeRecordHash(GENESIS_HASH, record));
});

test('the genesis constant is 64 hex zeros and never null', () => {
  assert.equal(GENESIS_HASH.length, 64);
  assert.match(GENESIS_HASH, /^0+$/);
});

test('hashes are 64 hex characters', () => {
  assert.match(computeRecordHash(GENESIS_HASH, record), /^[0-9a-f]{64}$/);
  assert.match(hashContent({ name: 'x' }), /^[0-9a-f]{64}$/);
});

test('content hashing is key-order independent too', () => {
  assert.equal(hashContent({ a: 1, b: 2 }), hashContent({ b: 2, a: 1 }));
});

test('chain version is pinned — changing the field set must be a deliberate bump', () => {
  assert.equal(CHAIN_VERSION, 1);
});

test('preserved evidence digests are INSIDE the hash — inlined content cannot be rewritten silently', () => {
  // Regression. preserved_before/preserved_after were outside the hashed field
  // set, so a record's inlined evidence could be replaced while the chain still
  // verified as intact — a hole in the mechanism PRD §2.4 sells.
  const withEvidence = { ...record, evidencePreserved: true, preservedAfterHash: 'c'.repeat(64) };
  const rewritten = { ...withEvidence, preservedAfterHash: 'd'.repeat(64) };
  assert.notEqual(
    computeRecordHash(GENESIS_HASH, rewritten),
    computeRecordHash(GENESIS_HASH, withEvidence),
    'changing preserved evidence must change the record hash',
  );
  assert.notEqual(
    computeRecordHash(GENESIS_HASH, { ...record, preservedBeforeHash: 'e'.repeat(64) }),
    computeRecordHash(GENESIS_HASH, record),
  );
});
