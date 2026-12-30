/**
 * Request authentication for non-public HTTP endpoints (ADR 0002).
 *
 * Primary path: `Authorization: Bearer <token>` where the opaque token names
 * its tenant and carries a secret whose SHA-256 digest is stored in
 * `agent_credential`. The tenant prefix establishes RLS context before lookup,
 * so the request path never needs an unscoped credential table or BYPASSRLS.
 *
 * Development/test fallback: the gated `X-Wikern-Tenant-Id` header remains
 * available only when `ALLOW_HEADER_TENANT=true`, which production refuses.
 *
 * Authorization (per-action permissions/scopes) is still unenforced and owned
 * by Story 3.2; this module proves WHO and WHICH TENANT, not what they may do.
 */

import type { FastifyReply, FastifyRequest } from 'fastify';
import { withTenant, type PoolLike } from '@wikern/shared';
import { InvalidCredentialError, authenticateCredential, parseCredentialToken } from '@wikern/identity';
import { registerEnforcement } from './controls.ts';
import { TENANT_HEADER, resolveTenant } from './tenant-context.ts';

// Declared in CONTROL_STATUS, enforced here next to the implementation.
registerEnforcement('auth');

export type RequestPrincipal =
  | {
      readonly authMode: 'credential';
      readonly tenantId: string;
      readonly actorType: 'agent';
      readonly actorId: string;
      readonly credentialId: string;
    }
  | {
      readonly authMode: 'header';
      readonly tenantId: string;
    };

function replyUnauthenticated(request: FastifyRequest, reply: FastifyReply): undefined {
  void reply.code(401).send({
    code: 'unauthenticated',
    correlationId: request.correlationId,
    retryable: false,
  });
  return undefined;
}

function bearerToken(header: string | string[] | undefined): string | undefined {
  if (typeof header !== 'string') return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1];
}

/**
 * Resolve the authenticated principal and tenant for a request.
 *
 * @returns the principal, or `undefined` after having already sent the standard
 * `401 unauthenticated` response — callers must return immediately when
 * `undefined`.
 */
export async function resolvePrincipal(
  pool: PoolLike,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<RequestPrincipal | undefined> {
  const authorization = request.headers.authorization;

  if (authorization !== undefined) {
    const token = bearerToken(authorization);
    if (token === undefined) return replyUnauthenticated(request, reply);

    const parsed = parseCredentialToken(token);
    if (parsed === null) return replyUnauthenticated(request, reply);

    const suppliedTenant = request.headers[TENANT_HEADER];
    if (suppliedTenant !== undefined) {
      if (typeof suppliedTenant !== 'string' || suppliedTenant.toLowerCase() !== parsed.tenantId) {
        return replyUnauthenticated(request, reply);
      }
    }

    try {
      const authenticated = await withTenant(pool, parsed.tenantId, (uow) =>
        authenticateCredential(uow, token),
      );
      return {
        authMode: 'credential',
        tenantId: authenticated.tenantId,
        actorType: 'agent',
        actorId: authenticated.agentId,
        credentialId: authenticated.credentialId,
      };
    } catch (error) {
      if (error instanceof InvalidCredentialError) return replyUnauthenticated(request, reply);
      throw error;
    }
  }

  if (request.server.wikern.allowHeaderTenant !== true) {
    return replyUnauthenticated(request, reply);
  }

  const tenantId = resolveTenant(request, reply);
  if (tenantId === undefined) return undefined;
  return { authMode: 'header', tenantId };
}
