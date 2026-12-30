/**
 * FR-167 — a declared control must not certify enforcement that does not exist.
 *
 * The failure this defends against is documented and real: Story 1.6 declared
 * `rateLimit` on every endpoint and enforced none of it, and CI stayed green
 * because the contract check only asks whether the dimension is *present*.
 *
 * Every test below plants the mistake and proves the mechanism catches it. A
 * guard that has never been shown to fail has never been shown to work.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTROL_STATUS,
  ControlEnforcementError,
  assertEnforcementWired,
  registerEnforcement,
  resetEnforcementForTest,
  unenforcedControls,
  type ControlName,
} from '../../apps/api/src/controls.ts';

/** Wire exactly the controls the table currently claims are enforced. */
function wireEverythingClaimed(): void {
  for (const [name, status] of Object.entries(CONTROL_STATUS) as Array<[ControlName, { enforced: boolean }]>) {
    if (status.enforced) registerEnforcement(name);
  }
}

beforeEach(resetEnforcementForTest);

test('a control claimed as enforced but never wired refuses startup', () => {
  // Wire everything EXCEPT idempotency — the exact shape of "the flag was
  // flipped and the wiring was forgotten".
  for (const [name, status] of Object.entries(CONTROL_STATUS) as Array<[ControlName, { enforced: boolean }]>) {
    if (status.enforced && name !== 'idempotency') registerEnforcement(name);
  }

  assert.throws(
    () => assertEnforcementWired(),
    (error: unknown) => {
      assert.ok(error instanceof ControlEnforcementError);
      assert.match(error.message, /'idempotency' is marked enforced/);
      return true;
    },
  );
});

test('a control that IS wired but still marked unenforced also refuses startup', () => {
  // The opposite drift, and the likelier one — it already happened once during
  // Story 1.7: the limiter was written before the flag was flipped, and this
  // assertion is what stopped the server until they agreed. Silently
  // under-claiming is not harmless; it is how a control stops being tested.
  //
  // Picked from the table rather than hard-coded, so landing the next story
  // does not turn this test into a lie about which controls exist.
  const stillOpen = (Object.entries(CONTROL_STATUS) as Array<[ControlName, { enforced: boolean }]>).find(
    ([, status]) => !status.enforced,
  );
  assert.ok(stillOpen, 'expected at least one unenforced control while auth and authorization are pending');
  const [name] = stillOpen;

  wireEverythingClaimed();
  registerEnforcement(name);

  assert.throws(
    () => assertEnforcementWired(),
    (error: unknown) => {
      assert.ok(error instanceof ControlEnforcementError);
      assert.match(error.message, new RegExp(`'${name}' has enforcement wired but is still marked unenforced`));
      return true;
    },
  );
});

test('every problem is reported at once, not just the first', () => {
  // Matches loadConfig's behaviour: an operator fixing a boot failure should
  // learn everything that is wrong in one pass, not discover the next problem
  // on the next restart.
  //
  // Nothing is wired at all, so every enforced control is missing; plus one
  // unenforced control wired, so both directions appear together.
  const stillOpen = (Object.entries(CONTROL_STATUS) as Array<[ControlName, { enforced: boolean }]>).find(
    ([, status]) => !status.enforced,
  );
  assert.ok(stillOpen, 'expected at least one unenforced control while audit/channel controls remain');
  const [openName] = stillOpen;
  registerEnforcement(openName);

  assert.throws(
    () => assertEnforcementWired(),
    (error: unknown) => {
      assert.ok(error instanceof ControlEnforcementError);
      assert.ok(error.problems.length >= 3, `expected several problems, got ${error.problems.length}`);
      assert.ok(error.problems.some((p) => p.includes('validation')));
      assert.ok(error.problems.some((p) => p.includes(openName)));
      return true;
    },
  );
});

test('the current table and the current wiring agree', () => {
  wireEverythingClaimed();
  assert.doesNotThrow(() => assertEnforcementWired());
});

test('every unenforced control names the story that will close it', () => {
  // An unenforced control with no owner is a gap nobody has accepted. The
  // owner field is what stops this table becoming a permanent excuse.
  for (const [name, status] of Object.entries(CONTROL_STATUS)) {
    if (!status.enforced) {
      assert.ok(status.owner.length > 0, `${name} is unenforced with no owner`);
      assert.match(status.owner, /Story/, `${name}'s owner should name a story, got: ${status.owner}`);
    }
  }
});

test('unenforcedControls tells the truth about a protected endpoint', () => {
  // What the generated documentation shows a caller. Someone planning around a
  // control that is not applied is making a decision on false information.
  //
  // Asserted against CONTROL_STATUS rather than a fixed list: the whole point
  // is that this output tracks reality as stories land.
  const gaps = unenforcedControls({ auth: 'session', authorization: { action: 'x', resourceType: 'y' } });
  assert.equal(gaps.includes('auth'), !CONTROL_STATUS.auth.enforced);
  assert.equal(gaps.includes('authorization'), !CONTROL_STATUS.authorization.enforced);
  assert.equal(gaps.includes('rateLimit'), !CONTROL_STATUS.rateLimit.enforced);
});

test('unenforcedControls does not report auth gaps for a genuinely public endpoint', () => {
  const gaps = unenforcedControls({ auth: 'public', authorization: 'none' });
  assert.equal(gaps.includes('auth'), false, 'a public endpoint has no auth gap by definition');
  assert.equal(gaps.includes('authorization'), false);
});
