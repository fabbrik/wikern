/**
 * Rate limiting and throttling (FR-168, NFR-43) — Story 1.7.
 *
 * Every endpoint already declares `rateLimit: { bucket, cost }`. Story 1.6
 * shipped those declarations enforcing nothing, which is the failure
 * `controls.ts` now exists to make impossible. This is the enforcement.
 *
 * ── The algorithm ───────────────────────────────────────────────────────────
 *
 * A fixed window, not a token bucket or a sliding log:
 *
 *   * a fixed window is two Valkey commands (INCRBY, EXPIRE) in one pipeline,
 *     and its state is a single integer
 *   * a sliding log is exact but stores one entry per request, which is
 *     unbounded memory for an attacker to drive
 *   * a token bucket needs a read-modify-write and therefore a Lua script or a
 *     WATCH loop to stay correct under concurrency
 *
 * The known cost of a fixed window is the boundary burst: a caller can spend a
 * full window at the end of one and again at the start of the next, so the true
 * worst case is 2× the nominal limit over a window's width. That is acceptable
 * for FR-168's purpose — stopping one consumer from degrading the platform —
 * and is written down here rather than discovered later.
 *
 * ── Why loss is harmless ────────────────────────────────────────────────────
 *
 * The AC says the state lives in Valkey "where loss is harmless". That is a
 * design constraint, not a throwaway: if Valkey drops the counters, every caller
 * gets a fresh window. The failure mode is therefore *permitting too much
 * briefly*, never wrongly rejecting, and never losing durable state — which is
 * why this state must NOT live in Postgres alongside evidence.
 *
 * This is deliberately the opposite posture from NFR-39's permission service,
 * which fails CLOSED. A rate limiter that fails closed converts a cache outage
 * into a total outage.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { registerEnforcement } from './controls.ts';
import type { RateLimitRule } from './contract.ts';
import { TENANT_HEADER } from './tenant-context.ts';

// Enforcement registered from the module that implements it, so CONTROL_STATUS
// and reality cannot drift apart without failing startup.
registerEnforcement('rateLimit');

export interface RateLimitDecision {
  readonly allowed: boolean;
  /** Requests still available in this window. Never negative. */
  readonly remaining: number;
  /** Seconds until the window resets — the value sent as `Retry-After`. */
  readonly resetSeconds: number;
  readonly limit: number;
}

/**
 * The storage seam.
 *
 * Exists so the algorithm can be tested without a network, and so a Valkey
 * outage has one place to degrade. Implementations must be atomic: `incrBy` has
 * to return the post-increment value, or two concurrent requests both read the
 * pre-increment count and both pass.
 */
export interface RateLimitStore {
  /** Atomically add `amount` and return the new total, setting a TTL on create. */
  incrBy(key: string, amount: number, windowSeconds: number): Promise<number>;
  /** Seconds remaining on the key's TTL, or the full window if unknown. */
  ttl(key: string): Promise<number>;
}

export interface BucketLimit {
  /** Maximum cost per window. */
  readonly limit: number;
  readonly windowSeconds: number;
}

/**
 * Defaults per declared bucket.
 *
 * Deliberately generous: the purpose at MVP is to bound abuse, not to shape
 * traffic. Real numbers need NFR-7's concurrency target settled (OQ-1), so
 * tightening these is a decision with data behind it rather than a guess baked
 * into the first implementation.
 */
export const BUCKET_LIMITS: Readonly<Record<string, BucketLimit>> = {
  read: { limit: 1_000, windowSeconds: 60 },
  write: { limit: 300, windowSeconds: 60 },
  // Login/password attempts are scrypt-expensive and credential-guessing
  // surface, so they get a small peer-address-keyed budget of their own.
  auth: { limit: 10, windowSeconds: 60 },
  // Probes are expected to be frequent and are usually unauthenticated, so they
  // scope by peer address. A separate bucket keeps an aggressive probe interval
  // from consuming a tenant's actual read allowance.
  ops: { limit: 6_000, windowSeconds: 60 },
};

const FALLBACK_LIMIT: BucketLimit = { limit: 300, windowSeconds: 60 };

export function limitFor(bucket: string): BucketLimit {
  return BUCKET_LIMITS[bucket] ?? FALLBACK_LIMIT;
}

/**
 * The key a request counts against.
 *
 * Per tenant AND per bucket, so one tenant's writes cannot exhaust another's
 * reads. The tenant id is the whole scope today; when API keys arrive (Story
 * 2.3) the key identifier joins it, which is why `principal` is separate from
 * `tenantId` rather than being folded in.
 *
 * NFR-43/FR-212: the key never appears in a response. A caller learning another
 * tenant's key shape learns that the tenant exists.
 */
export function rateLimitKey(tenantId: string, bucket: string, principal = 'tenant'): string {
  return `rl:${bucket}:${principal}:${tenantId}`;
}

/**
 * Charge a request against its bucket.
 *
 * The cost is added BEFORE the allow decision, so a request that exceeds the
 * limit still consumes its cost. Otherwise a caller sending only oversized
 * requests would be refused without ever being charged, and would never back
 * off.
 */
export async function consume(
  store: RateLimitStore,
  tenantId: string,
  rule: RateLimitRule,
  principal?: string,
): Promise<RateLimitDecision> {
  const { limit, windowSeconds } = limitFor(rule.bucket);
  const key = rateLimitKey(tenantId, rule.bucket, principal);

  const total = await store.incrBy(key, rule.cost, windowSeconds);
  const allowed = total <= limit;
  const resetSeconds = allowed ? windowSeconds : await store.ttl(key);

  return {
    allowed,
    remaining: Math.max(0, limit - total),
    resetSeconds: Math.max(1, resetSeconds),
    limit,
  };
}

/**
 * Apply the standard 429 headers.
 *
 * `Retry-After` is what makes the throttle actionable — FR-168 asks for
 * "documented status and retry semantics", and a 429 without it just tells a
 * client to guess.
 *
 * Only ever describes the CALLER's own consumption. A header revealing global
 * or other-tenant usage would leak exactly what the AC forbids.
 */
export function applyHeaders(reply: FastifyReply, decision: RateLimitDecision): void {
  reply.header('RateLimit-Limit', String(decision.limit));
  reply.header('RateLimit-Remaining', String(decision.remaining));
  reply.header('RateLimit-Reset', String(decision.resetSeconds));
  if (!decision.allowed) reply.header('Retry-After', String(decision.resetSeconds));
}

/**
 * In-memory store.
 *
 * Used by tests, and as the degraded path when Valkey is unreachable — a
 * single-process limiter is weaker than a shared one but strictly better than
 * none, and it keeps the failure mode "permits more than intended" rather than
 * "rejects everything".
 */
export class MemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, { total: number; expiresAt: number }>();

  private sweep(now: number): void {
    for (const [key, window] of this.windows) if (window.expiresAt <= now) this.windows.delete(key);
  }

  async incrBy(key: string, amount: number, windowSeconds: number): Promise<number> {
    const now = Date.now();
    this.sweep(now);
    const existing = this.windows.get(key);
    if (existing === undefined || existing.expiresAt <= now) {
      this.windows.set(key, { total: amount, expiresAt: now + windowSeconds * 1000 });
      return amount;
    }
    existing.total += amount;
    return existing.total;
  }

  async ttl(key: string): Promise<number> {
    const window = this.windows.get(key);
    if (window === undefined) return 0;
    return Math.max(0, Math.ceil((window.expiresAt - Date.now()) / 1000));
  }

  /** Test seam. */
  clear(): void {
    this.windows.clear();
  }
}

/** Minimal surface of the Valkey client this module needs. */
export interface ValkeyLike {
  incrby(key: string, amount: number): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  ttl(key: string): Promise<number>;
}

/**
 * Valkey-backed store.
 *
 * `INCRBY` then `EXPIRE` only when the counter was just created: re-setting the
 * TTL on every request would slide the window forward for as long as a caller
 * keeps sending, so a steady stream of traffic would never reset and the limit
 * would become permanent rather than periodic.
 */
export class ValkeyRateLimitStore implements RateLimitStore {
  private readonly client: ValkeyLike;

  constructor(client: ValkeyLike) {
    this.client = client;
  }

  async incrBy(key: string, amount: number, windowSeconds: number): Promise<number> {
    const total = await this.client.incrby(key, amount);
    if (total === amount) await this.client.expire(key, windowSeconds);
    return total;
  }

  async ttl(key: string): Promise<number> {
    const remaining = await this.client.ttl(key);
    // -1 = no expiry, -2 = no key. Neither should happen; both mean "treat the
    // window as fresh" rather than reporting a negative Retry-After.
    return remaining < 0 ? 0 : remaining;
  }
}

/**
 * Wrap a store so a backing-store failure degrades instead of rejecting.
 *
 * A limiter that throws on a Valkey blip turns a cache outage into a 500 for
 * every request — strictly worse than the abuse it exists to prevent.
 */
export function degradeGracefully(primary: RateLimitStore, fallback: RateLimitStore): RateLimitStore {
  return {
    async incrBy(key, amount, windowSeconds) {
      try {
        return await primary.incrBy(key, amount, windowSeconds);
      } catch {
        return fallback.incrBy(key, amount, windowSeconds);
      }
    },
    async ttl(key) {
      try {
        return await primary.ttl(key);
      } catch {
        return fallback.ttl(key);
      }
    },
  };
}

export interface ThrottleContext {
  readonly store: RateLimitStore;
  readonly tenantId: string;
  readonly rule: RateLimitRule;
}

/**
 * Enforce the limit for one request. Returns `true` when the caller may proceed.
 *
 * The 429 body is the standard `ErrorShape` and is `retryable: true` — the one
 * error in the system where retrying is genuinely the correct client behaviour.
 */
export async function enforce(
  request: FastifyRequest,
  reply: FastifyReply,
  context: ThrottleContext,
): Promise<boolean> {
  const decision = await consume(context.store, context.tenantId, context.rule);
  applyHeaders(reply, decision);

  if (!decision.allowed) {
    request.log.warn({ bucket: context.rule.bucket }, 'rate limit exceeded');
    await reply.code(429).send({ code: 'rate_limited', correlationId: request.correlationId, retryable: true });
    return false;
  }
  return true;
}

// ── The active store ────────────────────────────────────────────────────────
//
// Module-level rather than threaded through every call site, because the
// limiter has to be applied by `registerEndpoint` — the one place every route
// passes through. Deriving enforcement from the contract is the whole point: a
// per-handler call is a convention, and this codebase has now been bitten three
// times by controls that depended on someone remembering.

let activeStore: RateLimitStore = new MemoryRateLimitStore();

export function setRateLimitStore(store: RateLimitStore): void {
  activeStore = store;
}

export function currentRateLimitStore(): RateLimitStore {
  return activeStore;
}

/**
 * Who this request counts against, before authentication exists.
 *
 * Falls back to the peer address when no tenant is resolvable, so an
 * unauthenticated flood is still bounded. Story 2.3 replaces the header with a
 * real principal; the shape of this function does not change.
 */
export function principalFor(request: { headers: Record<string, unknown>; ip: string }): string {
  // Read through TENANT_HEADER rather than a literal: the first version of this
  // hard-coded 'x-wikern-tenant', which silently never matched, so every request
  // fell back to IP scoping and the per-tenant limit did not exist. The
  // integration test caught it only because a request reached the handler and
  // came back 401.
  const header = request.headers[TENANT_HEADER];
  return typeof header === 'string' && header.length > 0 ? header : `ip:${request.ip}`;
}
