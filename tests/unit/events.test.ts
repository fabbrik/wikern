/**
 * Story 1.3 AC2 — the envelope contract (AD-21).
 *
 * Every rejection path is tested, not just the happy one: an envelope validator
 * that only proves the good case is a validator nobody has actually tested.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseEnvelope,
  assertThinPayload,
  EnvelopeError,
  UnknownEnvelopeVersionError,
  ENVELOPE_VERSION,
  MAX_PAYLOAD_STRING_LENGTH,
} from '../../packages/shared/src/events.ts';

const valid = {
  eventId: '018f3a1c-0000-7000-8000-00000000000e',
  type: 'PageVersionPublished',
  version: ENVELOPE_VERSION,
  tenantId: '018f3a1c-0000-7000-8000-00000000000a',
  aggregateId: '018f3a1c-0000-7000-8000-00000000000f',
  aggregateVersion: 3,
  occurredAt: '2026-08-04T12:00:00.000Z',
  payload: { pageId: '018f3a1c-0000-7000-8000-00000000000f', versionNumber: 3 },
};

test('accepts a well-formed envelope', () => {
  const parsed = parseEnvelope(valid);
  assert.equal(parsed.type, 'PageVersionPublished');
  assert.equal(parsed.aggregateVersion, 3);
});

// --- unknown major version: reject, never best-effort ----------------------

test('REJECTS an unknown major version rather than parsing best-effort', () => {
  assert.throws(
    () => parseEnvelope({ ...valid, version: ENVELOPE_VERSION + 1 }),
    (error: unknown) => {
      assert.ok(error instanceof UnknownEnvelopeVersionError);
      assert.equal(error.received, ENVELOPE_VERSION + 1);
      assert.equal(error.supported, ENVELOPE_VERSION);
      return true;
    },
  );
});

test('rejects an older major version too — unknown means unknown in both directions', () => {
  assert.throws(() => parseEnvelope({ ...valid, version: 0 }), UnknownEnvelopeVersionError);
});

test('checks the version BEFORE other fields — an unknown major makes them unreliable', () => {
  // Everything else is garbage, but the version error is what surfaces.
  assert.throws(
    () => parseEnvelope({ version: 99, type: '!!!', eventId: 'nope' }),
    UnknownEnvelopeVersionError,
  );
});

// --- thin payload (AD-21) --------------------------------------------------

test('rejects a nested object in the payload', () => {
  assert.throws(() => parseEnvelope({ ...valid, payload: { page: { id: 'x' } } }), EnvelopeError);
});

test('rejects an array in the payload', () => {
  assert.throws(() => parseEnvelope({ ...valid, payload: { tags: ['a', 'b'] } }), EnvelopeError);
});

test('rejects a string longer than the identifier bound — that is content, not an identifier', () => {
  const content = 'x'.repeat(MAX_PAYLOAD_STRING_LENGTH + 1);
  assert.throws(
    () => parseEnvelope({ ...valid, payload: { body: content } }),
    (error: unknown) => {
      assert.ok(error instanceof EnvelopeError);
      // The bound must appear in the message so the fix is obvious.
      assert.match(error.message, new RegExp(String(MAX_PAYLOAD_STRING_LENGTH)));
      assert.match(error.message, /payload\.body/);
      return true;
    },
  );
});

test('accepts a string exactly at the bound', () => {
  const atLimit = 'x'.repeat(MAX_PAYLOAD_STRING_LENGTH);
  assert.doesNotThrow(() => parseEnvelope({ ...valid, payload: { slug: atLimit } }));
});

test('accepts identifiers, numbers, booleans and null', () => {
  assert.doesNotThrow(() =>
    parseEnvelope({ ...valid, payload: { id: 'abc', n: 1, flag: true, missing: null } }),
  );
});

test('assertThinPayload rejects a non-object', () => {
  assert.throws(() => assertThinPayload('nope'), EnvelopeError);
  assert.throws(() => assertThinPayload([1, 2]), EnvelopeError);
});

// --- structural rules ------------------------------------------------------

test('rejects a non-PascalCase type', () => {
  for (const type of ['page_published', 'pagePublished', 'PAGE', 'Page']) {
    assert.throws(() => parseEnvelope({ ...valid, type }), EnvelopeError, `expected "${type}" to be rejected`);
  }
});

test('accepts a multi-word PascalCase type', () => {
  assert.doesNotThrow(() => parseEnvelope({ ...valid, type: 'OrganizationCreated' }));
});

test('rejects non-UUID identifiers', () => {
  for (const field of ['eventId', 'tenantId', 'aggregateId']) {
    assert.throws(() => parseEnvelope({ ...valid, [field]: 'not-a-uuid' }), EnvelopeError, field);
  }
});

test('rejects a non-positive aggregateVersion', () => {
  assert.throws(() => parseEnvelope({ ...valid, aggregateVersion: 0 }), EnvelopeError);
  assert.throws(() => parseEnvelope({ ...valid, aggregateVersion: 1.5 }), EnvelopeError);
});

test('rejects a malformed occurredAt', () => {
  assert.throws(() => parseEnvelope({ ...valid, occurredAt: 'yesterday' }), EnvelopeError);
});
