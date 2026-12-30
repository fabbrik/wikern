/**
 * Idempotency-Key handling (FR-167).
 *
 * A replayed key returns the ORIGINAL response rather than repeating the effect —
 * the property a client needs to retry safely after an ambiguous network failure.
 *
 * SCOPED PER TENANT. A globally-scoped key lets one tenant's key collide with
 * another's, and the collision would serve one tenant a response belonging to
 * another: a cross-tenant leak through a header nobody classifies as security
 * relevant. The primary key is `(tenant_id, key)` and the table carries the same
 * RLS treatment as every other.
 *
 * A replay carrying DIFFERENT content is a caller bug, not a retry, and is
 * rejected — serving the original response would answer a question that was not
 * asked.
 *
 * CONCURRENCY: two retries can arrive at once before either has stored its
 * response. A pre-transaction lookup alone lets both pass and both execute the
 * effect. `runIdempotent` therefore runs lookup, effect, and storage inside ONE
 * tenant-scoped transaction, serialized per `(tenant, key)` with a
 * transaction-scoped advisory lock. The loser waits, then sees the winner's
 * committed row and replays it (or rejects a mismatched body) without touching
 * domain tables. If the winner rolls back, the lock releases and the waiter
 * becomes the executor.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { withTenant, type PoolLike, type UnitOfWork } from '@wikern/shared';
import { createHash } from 'node:crypto';
import { registerEnforcement } from './controls.ts';

// Declared in CONTROL_STATUS, enforced here. The call sits next to the
// implementation on purpose: a registration kept anywhere else drifts from the
// behaviour it claims within one story.
registerEnforcement('idempotency');

export const IDEMPOTENCY_HEADER = 'idempotency-key';

const KEY_MAX_LENGTH = 255;

export interface StoredResponse {
  readonly statusCode: number;
  readonly body: unknown;
}

export type IdempotentRunResult =
  | { readonly kind: 'response'; readonly statusCode: number; readonly body: unknown }
  | { readonly kind: 'mismatch' };

function hashRequest(method: string, path: string, body: unknown): string {
  return createHash('sha256').update(`${method}|${path}|${JSON.stringify(body ?? null)}`, 'utf8').digest('hex');
}

// Transaction-scoped: released on COMMIT or ROLLBACK, so a crashed request never
// leaves a stuck lock. Two hashes prevent unrelated tenant/key pairs from
// colliding in the lock space more often than a single 64-bit hash would.
const LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtext($1::text), hashtext($2::text));`;

const LOOKUP_SQL = `
  SELECT status_code, response_body, request_hash
  FROM idempotency_key
  WHERE tenant_id = $1 AND key = $2;
`;

const STORE_SQL = `
  INSERT INTO idempotency_key (tenant_id, key, method, path, request_hash, status_code, response_body)
  VALUES ($1, $2, $3, $4, $5, $6, $7);
`;

interface IdempotencyRow {
  status_code: number;
  response_body: unknown;
  request_hash: string;
}

/**
 * Execute an idempotent operation in one tenant-scoped transaction.
 *
 * The callback receives the transaction's unit of work so the effect and the
 * stored response commit (or roll back) together. The callback MUST NOT write
 * domain state that depends on having been the first caller; serialization is
 * handled here before the callback is invoked.
 *
 * Domain errors thrown by `run` propagate after rolling back the transaction; a
 * failed operation never stores a key.
 */
export async function runIdempotent(
  pool: PoolLike,
  tenantId: string,
  key: string,
  request: FastifyRequest,
  run: (uow: UnitOfWork) => Promise<StoredResponse>,
): Promise<IdempotentRunResult> {
  const expected = hashRequest(request.method, request.url, request.body);

  return withTenant(pool, tenantId, async (uow) => {
    await uow.client.query(LOCK_SQL, [tenantId, key]);

    const found = (await uow.client.query(LOOKUP_SQL, [tenantId, key])) as {
      rows: IdempotencyRow[];
    };
    const row = found.rows[0];
    if (row !== undefined) {
      if (row.request_hash !== expected) return { kind: 'mismatch' };
      return { kind: 'response', statusCode: row.status_code, body: row.response_body };
    }

    const outcome = await run(uow);

    // Inside the SAME transaction as the effect. Storing the key afterwards
    // leaves a window where a crash duplicates the effect on retry.
    await uow.client.query(STORE_SQL, [
      uow.tenantId,
      key,
      request.method,
      request.url,
      expected,
      outcome.statusCode,
      JSON.stringify(outcome.body),
    ]);

    return { kind: 'response', statusCode: outcome.statusCode, body: outcome.body };
  });
}

/** Reject a malformed key before it reaches SQL. */
export function readKey(request: FastifyRequest, reply: FastifyReply): string | undefined | 'missing' {
  const raw = request.headers[IDEMPOTENCY_HEADER];
  if (raw === undefined) return 'missing';
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > KEY_MAX_LENGTH) {
    void reply.code(400).send({ code: 'invalid_request', correlationId: request.correlationId, retryable: false });
    return undefined;
  }
  return raw;
}
