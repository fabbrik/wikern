/**
 * Story 1.5 — the retention floor constant and its application-layer guard.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RETENTION_FLOOR_DAYS,
  RetentionFloorError,
  assertAtOrAboveFloor,
} from '../../packages/shared/src/retention.ts';
import { retainedUntil } from '../../packages/audit/src/internal/retention.ts';

test('the floor is the ratified 400 days', () => {
  // Driven by UJ-4's "auditor who arrives eleven months later": the journey must
  // work against the DEFAULT, not require a tenant to configure upward.
  assert.equal(RETENTION_FLOOR_DAYS, 400);
  assert.ok(RETENTION_FLOOR_DAYS > 334, 'must exceed eleven months with margin');
});

test('rejects anything below the floor, naming both values', () => {
  try {
    assertAtOrAboveFloor(RETENTION_FLOOR_DAYS - 1);
    assert.fail('expected RetentionFloorError');
  } catch (error) {
    assert.ok(error instanceof RetentionFloorError);
    assert.equal(error.floorDays, RETENTION_FLOOR_DAYS);
    assert.equal(error.requestedDays, RETENTION_FLOOR_DAYS - 1);
    assert.match(error.message, /UPWARD ONLY/);
  }
});

test('accepts the floor exactly and anything above it', () => {
  assert.doesNotThrow(() => assertAtOrAboveFloor(RETENTION_FLOOR_DAYS));
  assert.doesNotThrow(() => assertAtOrAboveFloor(RETENTION_FLOOR_DAYS + 1));
  assert.doesNotThrow(() => assertAtOrAboveFloor(2555)); // seven years
});

test('rejects non-integers and negatives rather than coercing', () => {
  for (const bad of [0, -1, 399.5, Number.NaN]) {
    assert.throws(() => assertAtOrAboveFloor(bad), RetentionFloorError, `${bad} must be rejected`);
  }
});

test('retainedUntil adds calendar days in UTC', () => {
  const from = new Date('2026-01-01T00:00:00.000Z');
  const until = retainedUntil(from, 400);
  assert.equal(until.toISOString(), '2027-02-05T00:00:00.000Z');
  // 2026 is not a leap year; 400 days from 1 Jan 2026 lands in Feb 2027.
  assert.equal(Math.round((until.getTime() - from.getTime()) / 86_400_000), 400);
});

test('retainedUntil handles a leap day without drifting', () => {
  const from = new Date('2028-02-28T12:00:00.000Z'); // 2028 is a leap year
  const until = retainedUntil(from, 1);
  assert.equal(until.toISOString(), '2028-02-29T12:00:00.000Z');
});
