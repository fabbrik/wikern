/**
 * Request authentication for non-public HTTP endpoints (ADR 0002).
 *
 * Primary path: `Authorization: Bearer <token>` where the opaque token names
 * its tenant and carries a secret whose SHA-256 digest is stored in either
 * `agent_credential` (`wikern_v1_...`) or `user_session` (`wikern_usr_v1_...`).
 * The tenant prefix establishes RLS context before lookup, so the request path
 * never needs an unscoped credential table or BYPASSRLS.
 *
 * Development/test fallback: the gated `X-Wikern-Tenant-Id` header remains
 * available only when `ALLOW_HEADER_TENANT=true`, which production refuses.
 *
 * Authorization: each protected endpoint contract declares an action; bearer
 * credentials and user sessions resolve an effective permission set (ADR 0003)
 * inside the auth transaction. Agents without role assignments use credential
 * scopes; agents with role assignments require both the role union and
 * credential scopes; users use their role union only. Empty/legacy grants and
 * resolution failures fail closed. The gated development header fallback
 * bypasses permission checks locally because it is already a local stand-in
 * refused in production.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { withTenant, type PoolLike } from '@wikern/shared';
import {
  InvalidCredentialError,
  InvalidUserSessionError,
  USER_SESSION_TOKEN_PREFIX,
  authenticateCredential,
  authenticateUserSession,
  parseCredentialToken,
  parseUserSessionToken,
  resolveEffectivePermissionSet,
  type EffectivePermissionSet,
} from '@wikern/identity';
import { registerEnforcement } from './controls.ts';
import type { AuthorizationRule } from './contract.ts';
import { TENANT_HEADER, resolveTenant } from './tenant-context.ts';

// Declared in CONTROL_STATUS, enforced here next to the implementation.
registerEnforcement('auth');
registerEnforcement('authorization');

declare module 'fastify' {
  interface FastifyInstance {
    wikernAuthPool?: PoolLike;
  }
  interface FastifyRequest {
    wikernPrincipal?: RequestPrincipal;
  }
}

export type RequestPrincipal =
  | {
      readonly authMode: 'credential';
      readonly tenantId: string;
      readonly actorType: 'agent';
      readonly actorId: string;
      readonly credentialId: string;
      readonly authorizationEpoch: number;
      readonly permissions: EffectivePermissionSet;
    }
  | {
      readonly authMode: 'user_session';
      readonly tenantId: string;
      readonly actorType: 'user';
      readonly actorId: string;
      readonly sessionId: string;
      readonly authorizationEpoch: number;
      readonly permissions: EffectivePermissionSet;
    }
  | {
      readonly authMode: 'header';
      readonly tenantId: string;
    };

/** Attach the request-path pool used by the contract auth/authz preHandler. */
export function attachAuthPool(app: FastifyInstance, pool: PoolLike): void {
  if (!app.hasDecorator('wikernAuthPool')) app.decorate('wikernAuthPool', pool);
}

/** Principal resolved by the contract preHandler for this request. */
export function requirePrincipal(request: FastifyRequest): RequestPrincipal {
  const principal = request.wikernPrincipal;
  if (principal === undefined) {
    throw new Error('request principal was not resolved before handler execution');
  }
  return principal;
}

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

    if (token.startsWith(USER_SESSION_TOKEN_PREFIX)) {
      const parsed = parseUserSessionToken(token);
      if (parsed === null) return replyUnauthenticated(request, reply);

      const suppliedTenant = request.headers[TENANT_HEADER];
      if (suppliedTenant !== undefined) {
        if (typeof suppliedTenant !== 'string' || suppliedTenant.toLowerCase() !== parsed.tenantId) {
          return replyUnauthenticated(request, reply);
        }
      }

      try {
        const resolved = await withTenant(pool, parsed.tenantId, async (uow) => {
          const authenticated = await authenticateUserSession(uow, token);
          const permissions = await resolveEffectivePermissionSet(uow, {
            kind: 'user',
            userId: authenticated.userId,
          });
          return { authenticated, permissions };
        });
        return {
          authMode: 'user_session',
          tenantId: resolved.authenticated.tenantId,
          actorType: 'user',
          actorId: resolved.authenticated.userId,
          sessionId: resolved.authenticated.sessionId,
          authorizationEpoch: resolved.permissions.authorizationEpoch,
          permissions: resolved.permissions,
        };
      } catch (error) {
        if (error instanceof InvalidUserSessionError) return replyUnauthenticated(request, reply);
        throw error;
      }
    }

    const parsed = parseCredentialToken(token);
    if (parsed === null) return replyUnauthenticated(request, reply);

    const suppliedTenant = request.headers[TENANT_HEADER];
    if (suppliedTenant !== undefined) {
      if (typeof suppliedTenant !== 'string' || suppliedTenant.toLowerCase() !== parsed.tenantId) {
        return replyUnauthenticated(request, reply);
      }
    }

    try {
      const resolved = await withTenant(pool, parsed.tenantId, async (uow) => {
        const authenticated = await authenticateCredential(uow, token);
        const permissions = await resolveEffectivePermissionSet(uow, {
          kind: 'agent',
          agentId: authenticated.agentId,
          credentialId: authenticated.credentialId,
          credentialScopes: authenticated.scopes,
        });
        return { authenticated, permissions };
      });
      return {
        authMode: 'credential',
        tenantId: resolved.authenticated.tenantId,
        actorType: 'agent',
        actorId: resolved.authenticated.agentId,
        credentialId: resolved.authenticated.credentialId,
        authorizationEpoch: resolved.permissions.authorizationEpoch,
        permissions: resolved.permissions,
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

/**
 * Authenticate and authorize a request against its contract rule. Called by
 * `registerEndpoint`'s preHandler so every protected route enforces the same
 * path and no handler can forget the check.
 */
export async function authorizeContractRequest(
  pool: PoolLike,
  request: FastifyRequest,
  reply: FastifyReply,
  rule: AuthorizationRule,
): Promise<boolean> {
  const principal = await resolvePrincipal(pool, request, reply);
  if (principal === undefined) return false;

  if (
    rule !== 'none' &&
    rule !== 'authenticated' &&
    (principal.authMode === 'credential' || principal.authMode === 'user_session') &&
    !principal.permissions.allows(rule.action)
  ) {
    void reply.code(403).send({
      code: 'forbidden',
      correlationId: request.correlationId,
      retryable: false,
    });
    return false;
  }

  request.wikernPrincipal = principal;
  return true;
}
