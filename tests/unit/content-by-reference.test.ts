/**
 * NFR-24 — "audit stores content by version-and-section reference and hash,
 * never by value."
 *
 * Until now this was approximated by `assertThinPayload`'s 128-character cap.
 * The first test below is the one that proves a cap is not the property: a short
 * document excerpt passes a length bound and is still content stored by value —
 * in an append-only ledger retained for 400 days, where it cannot be removed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertDigest, assertFieldNames, ContentByValueError } from '../../packages/shared/src/index.ts';

const VALID = 'a'.repeat(64);

test('a SHORT content snippet in a hash field is refused — a length cap would allow it', () => {
  // 24 characters. Well inside MAX_PAYLOAD_STRING_LENGTH, and unmistakably
  // content. This is the exact gap the proxy left open.
  assert.throws(
    () => assertDigest('afterHash', 'Q3 layoffs begin Monday'),
    (error: unknown) => {
      assert.ok(error instanceof ContentByValueError);
      assert.equal(error.field, 'afterHash');
      assert.match(error.message, /NFR-24/);
      return true;
    },
  );
});

test('a real digest is accepted', () => {
  assert.doesNotThrow(() => assertDigest('afterHash', VALID));
  assert.doesNotThrow(() => assertDigest('beforeHash', '0'.repeat(64)));
});

test('an absent digest is fine — creations have no before, deletions no after', () => {
  assert.doesNotThrow(() => assertDigest('beforeHash', undefined));
});

test('near-misses are refused: wrong length, uppercase, non-hex', () => {
  assert.throws(() => assertDigest('afterHash', 'a'.repeat(63)), ContentByValueError);
  assert.throws(() => assertDigest('afterHash', 'a'.repeat(65)), ContentByValueError);
  assert.throws(() => assertDigest('afterHash', 'A'.repeat(64)), ContentByValueError);
  assert.throws(() => assertDigest('afterHash', 'g'.repeat(64)), ContentByValueError);
  assert.throws(() => assertDigest('afterHash', ''), ContentByValueError);
});

test('changedFields holding a VALUE instead of a name is refused', () => {
  // The likely mistake: passing what changed rather than which field changed.
  assert.throws(
    () => assertFieldNames(['name', 'Acme Corporation Ltd.']),
    (error: unknown) => {
      assert.ok(error instanceof ContentByValueError);
      assert.equal(error.field, 'changedFields');
      assert.match(error.message, /Acme Corporation/);
      return true;
    },
  );
});

test('changedFields accepts ordinary field names, including nested paths', () => {
  assert.doesNotThrow(() => assertFieldNames(['name', 'retention_days', 'profile.email', '_internal']));
  assert.doesNotThrow(() => assertFieldNames([]));
  assert.doesNotThrow(() => assertFieldNames(undefined));
});

test('changedFields refuses sentences, whitespace and oversized entries', () => {
  assert.throws(() => assertFieldNames(['the name was changed']), ContentByValueError);
  assert.throws(() => assertFieldNames(['name ']), ContentByValueError);
  assert.throws(() => assertFieldNames(['x'.repeat(65)]), ContentByValueError);
  assert.throws(() => assertFieldNames(['']), ContentByValueError);
});

test('the error names the field, so a caller knows which argument to fix', () => {
  try {
    assertDigest('beforeHash', 'not a hash');
    assert.fail('should have thrown');
  } catch (error) {
    assert.ok(error instanceof ContentByValueError);
    assert.match(error.message, /beforeHash/);
    assert.match(error.message, /never by value/);
  }
});

test('the message does not echo the offending content back in full', () => {
  // An error that quotes the whole value would reproduce the content in logs —
  // which is the same NFR-24 violation, one layer down.
  const sensitiveContent = 'PATIENT: '.repeat(30);
  try {
    assertFieldNames([sensitiveContent]);
    assert.fail('should have thrown');
  } catch (error) {
    assert.ok(error instanceof ContentByValueError);
    assert.ok(error.message.length < 200, `message was ${error.message.length} chars`);
    assert.ok(!error.message.includes(sensitiveContent), 'the full value must not appear in the error');
  }
});
