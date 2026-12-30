/**
 * Resolving the tenant for a request — TEMPORARY.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THIS IS A STAND-IN AND IT IS GATED
 *
 * Bearer credentials are the primary authentication path (`apps/api/src/auth.ts`,
 * ADR 0002). This header fallback exists only for local development/tests until
 * every client and test uses credentials and the stand-in can be removed.
 *
 * Accepting a tenant from a request header is, on its own, a complete
 * authorization bypass: any caller could name any tenant. It is therefore:
 *
 *   - OFF by default (`ALLOW_HEADER_TENANT` must be explicitly enabled)
 *   - IMPOSSIBLE in production — `loadConfig` refuses to start
 *   - checked only after bearer authentication is absent
 *
 * The alternative was to build no tenant-scoped endpoint at all until Epic 2,
 * which would leave FR-212's uniformity and the error contract unexercised
 * against real data. This is the smaller risk, made loud.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import type { FastifyReply, FastifyRequest } from 'fastify';

export const TENANT_HEADER = 'x-wikern-tenant-id';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * @returns the tenant id, or `undefined` after having already sent an error
 * response — callers must `return reply` immediately when this is `undefined`.
 */
export function resolveTenant(request: FastifyRequest, reply: FastifyReply): string | undefined {
  if (request.server.wikern.allowHeaderTenant !== true) {
    void reply.code(401).send({
      code: 'unauthenticated',
      correlationId: request.correlationId,
      retryable: false,
    });
    return undefined;
  }

  const header = request.headers[TENANT_HEADER];
  if (typeof header !== 'string' || !UUID_RE.test(header)) {
    void reply.code(401).send({
      code: 'unauthenticated',
      correlationId: request.correlationId,
      retryable: false,
    });
    return undefined;
  }

  return header;
}
