/**
 * Story 1.7 — rate limiting (FR-168, NFR-43).
 *
 * The algorithm is tested here without a network; `tests/integration/rate-limit.test.ts`
 * proves the same behaviour through a real HTTP request against a real Valkey.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUCKET_LIMITS,
  MemoryRateLimitStore,
  ValkeyRateLimitStore,
  consume,
  degradeGracefully,
  limitFor,
  rateLimitKey,
  type RateLimitStore,
} from '../../apps/api/src/rate-limit.ts';

const READ = { bucket: 'read', cost: 1 };
const WRITE = { bucket: 'write', cost: 5 };
const TENANT_A = '018f3a1c-0000-7000-8000-00000000ab01';
const TENANT_B = '018f3a1c-0000-7000-8000-00000000ab02';

let store: MemoryRateLimitStore;
beforeEach(() => {
  store = new MemoryRateLimitStore();
});

test('a request under the limit is allowed and decrements what remains', async () => {
  const first = await consume(store, TENANT_A, READ);
  assert.equal(first.allowed, true);
  assert.equal(first.limit, BUCKET_LIMITS.read!.limit);
  assert.equal(first.remaining, BUCKET_LIMITS.read!.limit - 1);
});

test('exceeding the limit is refused, and remaining never goes negative', async () => {
  const limit = BUCKET_LIMITS.write!.limit;
  const calls = Math.ceil(limit / WRITE.cost);
  for (let i = 0; i < calls; i += 1) await consume(store, TENANT_A, WRITE);

  const refused = await consume(store, TENANT_A, WRITE);
  assert.equal(refused.allowed, false);
  assert.equal(refused.remaining, 0, 'a negative remaining would be nonsense in a header');
  assert.ok(refused.resetSeconds >= 1, 'Retry-After must be actionable, never 0 or negative');
});

test('cost is charged even when the request is refused', async () => {
  // Otherwise a caller sending only oversized requests is rejected without ever
  // being charged, and has no reason to back off.
  const expensive = { bucket: 'write', cost: BUCKET_LIMITS.write!.limit + 1 };
  const first = await consume(store, TENANT_A, expensive);
  assert.equal(first.allowed, false);

  const second = await consume(store, TENANT_A, { bucket: 'write', cost: 1 });
  assert.equal(second.allowed, false, 'the refused request must still have consumed its cost');
});

test('one tenant cannot exhaust another tenant', async () => {
  const limit = BUCKET_LIMITS.write!.limit;
  for (let i = 0; i < Math.ceil(limit / WRITE.cost) + 5; i += 1) await consume(store, TENANT_A, WRITE);

  const other = await consume(store, TENANT_B, WRITE);
  assert.equal(other.allowed, true, 'tenant isolation applies to limits as much as to data');
});

test('one bucket cannot exhaust another', async () => {
  const limit = BUCKET_LIMITS.write!.limit;
  for (let i = 0; i < Math.ceil(limit / WRITE.cost) + 5; i += 1) await consume(store, TENANT_A, WRITE);

  const read = await consume(store, TENANT_A, READ);
  assert.equal(read.allowed, true, 'exhausting writes must not stop reads');
});

test('the window expires and the allowance returns', async () => {
  const shortStore = new MemoryRateLimitStore();
  const total = await shortStore.incrBy('k', 10, 1);
  assert.equal(total, 10);

  await new Promise((resolve) => setTimeout(resolve, 1100));
  const afterExpiry = await shortStore.incrBy('k', 1, 1);
  assert.equal(afterExpiry, 1, 'an expired window starts over rather than accumulating');
});

test('an unknown bucket falls back to a limit rather than to unlimited', async () => {
  // Failing open on a typo would silently remove the control.
  const fallback = limitFor('a-bucket-nobody-declared');
  assert.ok(fallback.limit > 0);
  assert.ok(fallback.windowSeconds > 0);
});

test('the key is scoped by bucket and tenant, and never contains the raw limit state', () => {
  const key = rateLimitKey(TENANT_A, 'read');
  assert.match(key, /read/);
  assert.match(key, new RegExp(TENANT_A));
  assert.notEqual(rateLimitKey(TENANT_A, 'read'), rateLimitKey(TENANT_A, 'write'));
  assert.notEqual(rateLimitKey(TENANT_A, 'read'), rateLimitKey(TENANT_B, 'read'));
});

// --- degradation -----------------------------------------------------------

test('a failing backing store degrades to the fallback instead of rejecting', async () => {
  // A limiter that throws on a Valkey blip turns a cache outage into a 500 for
  // every request — strictly worse than the abuse it prevents.
  const broken: RateLimitStore = {
    async incrBy() {
      throw new Error('valkey is down');
    },
    async ttl() {
      throw new Error('valkey is down');
    },
  };

  const degraded = degradeGracefully(broken, new MemoryRateLimitStore());
  const decision = await consume(degraded, TENANT_A, READ);
  assert.equal(decision.allowed, true);
  assert.equal(decision.remaining, BUCKET_LIMITS.read!.limit - 1, 'the fallback still counts');
});

test('degradation still ENFORCES — it does not become unlimited', async () => {
  const broken: RateLimitStore = {
    async incrBy() {
      throw new Error('down');
    },
    async ttl() {
      throw new Error('down');
    },
  };
  const degraded = degradeGracefully(broken, new MemoryRateLimitStore());

  const limit = BUCKET_LIMITS.write!.limit;
  for (let i = 0; i < Math.ceil(limit / WRITE.cost); i += 1) await consume(degraded, TENANT_A, WRITE);
  const refused = await consume(degraded, TENANT_A, WRITE);
  assert.equal(refused.allowed, false, 'degraded must mean weaker, not absent');
});

// --- the Valkey adapter's contract -----------------------------------------

test('the TTL is set only when the counter is CREATED, not on every request', async () => {
  // Re-setting the TTL on every request slides the window forward for as long
  // as a caller keeps sending, so a steady stream would never reset and the
  // limit would become permanent instead of periodic.
  const calls: string[] = [];
  let counter = 0;
  const fake = {
    async incrby(_key: string, amount: number) {
      counter += amount;
      calls.push('incrby');
      return counter;
    },
    async expire() {
      calls.push('expire');
      return 1;
    },
    async ttl() {
      return 30;
    },
  };

  const valkeyStore = new ValkeyRateLimitStore(fake);
  await valkeyStore.incrBy('k', 1, 60);
  await valkeyStore.incrBy('k', 1, 60);
  await valkeyStore.incrBy('k', 1, 60);

  assert.deepEqual(calls, ['incrby', 'expire', 'incrby', 'incrby']);
});

test('a negative TTL from Valkey never becomes a negative Retry-After', async () => {
  // -1 means "no expiry", -2 means "no key". Passing either through would emit
  // a Retry-After a client cannot act on.
  const fake = {
    async incrby() {
      return 1;
    },
    async expire() {
      return 1;
    },
    async ttl() {
      return -2;
    },
  };
  assert.equal(await new ValkeyRateLimitStore(fake).ttl('k'), 0);
});
