/** Architecture, Consistency Conventions: UUIDv7 primary keys. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newId } from '../../packages/shared/src/ids.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('produces a well-formed UUIDv7 with the correct version and variant nibbles', () => {
  for (let i = 0; i < 200; i += 1) assert.match(newId(), UUID_RE);
});

test('is time-ordered — later timestamps sort after earlier ones', () => {
  const early = newId(1_000_000_000_000);
  const late = newId(2_000_000_000_000);
  assert.ok(early < late, `${early} should sort before ${late}`);
});

test('is unique within the same millisecond', () => {
  const now = Date.now();
  const ids = new Set(Array.from({ length: 1000 }, () => newId(now)));
  assert.equal(ids.size, 1000);
});
