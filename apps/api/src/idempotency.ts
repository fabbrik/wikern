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
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { withTenant, type Queryable, type UnitOfWork } from '@waiqi/shared';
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

function hashRequest(method: string, path: string, body: unknown): string {
  return createHash('sha256').update(`${method}|${path}|${JSON.stringify(body ?? null)}`, 'utf8').digest('hex');
}

const LOOKUP_SQL = `
  SELECT status_code, response_body, request_hash
  FROM idempotency_key
  WHERE tenant_id = $1 AND key = $2;
`;

const STORE_SQL = `
  INSERT INTO idempotency_key (tenant_id, key, method, path, request_hash, status_code, response_body)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
  ON CONFLICT (tenant_id, key) DO NOTHING;
`;

/**
 * Look for a prior response under this key.
 *
 * @returns the stored response to replay, `'mismatch'` if the key was reused with
 * different content, or `undefined` if this is the first use.
 */
export async function lookupIdempotent(
  pool: Queryable,
  tenantId: string,
  key: string,
  request: FastifyRequest,
): Promise<StoredResponse | 'mismatch' | undefined> {
  const expected = hashRequest(request.method, request.url, request.body);

  return withTenant(pool, tenantId, async (uow) => {
    const found = (await uow.client.query(LOOKUP_SQL, [tenantId, key])) as {
      rows: Array<{ status_code: number; response_body: unknown; request_hash: string }>;
    };
    const row = found.rows[0];
    if (row === undefined) return undefined;
    if (row.request_hash !== expected) return 'mismatch';
    return { statusCode: row.status_code, body: row.response_body };
  });
}

export async function storeIdempotent(
  uow: UnitOfWork,
  key: string,
  request: FastifyRequest,
  response: StoredResponse,
): Promise<void> {
  await uow.client.query(STORE_SQL, [
    uow.tenantId,
    key,
    request.method,
    request.url,
    hashRequest(request.method, request.url, request.body),
    response.statusCode,
    JSON.stringify(response.body),
  ]);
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
