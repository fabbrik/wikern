/**
 * User authentication endpoints (ADR 0004).
 *
 * Login verifies a tenant-scoped email/password pair, creates a hashed opaque
 * session, and returns the plaintext token once. The token is never stored in
 * idempotency storage or logs, so login declares `idempotency: 'not-required'`.
 * Logout revokes only the caller's session and requires a user-session
 * principal (agent credentials are forbidden, not silently logged out).
 */

import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { TenantContextError, withTenant } from '@wikern/shared';
import {
  InvalidIdentityInputError,
  InvalidUserCredentialsError,
  UserSessionNotFoundError,
  authenticateUserPassword,
  createUserSession,
  revokeUserSession,
} from '@wikern/identity';
import { API_PREFIX, ErrorSchema } from '../server.ts';
import { defineEndpoint, registerEndpoint } from '../contract.ts';
import { attachAuthPool, requirePrincipal } from '../auth.ts';

const LoginBodySchema = Type.Object(
  {
    tenantId: Type.String({ format: 'uuid' }),
    email: Type.String({ minLength: 1, maxLength: 320 }),
    password: Type.String({ minLength: 1, maxLength: 1024 }),
  },
  { additionalProperties: false },
);

const LoginResultSchema = Type.Object({
  token: Type.String(),
  expiresAt: Type.String(),
  user: Type.Object({
    id: Type.String({ format: 'uuid' }),
    name: Type.String(),
    email: Type.String(),
  }),
});

export const loginEndpoint = defineEndpoint({
  method: 'POST',
  path: '/auth/login',
  summary: 'Authenticate a tenant user with email/password and issue a session token',
  auth: 'public',
  authorization: 'none',
  body: LoginBodySchema,
  response: {
    200: LoginResultSchema,
    400: ErrorSchema,
    401: ErrorSchema,
    429: ErrorSchema,
  },
  errors: ['invalid_request', 'unauthenticated', 'rate_limited'],
  idempotency: 'not-required',
  rateLimit: { bucket: 'auth', cost: 1 },
  auditBehavior: 'none',
});

export const logoutEndpoint = defineEndpoint({
  method: 'POST',
  path: '/auth/logout',
  summary: 'Revoke the authenticated user session (idempotent)',
  auth: 'session',
  authorization: 'authenticated',
  response: {
    204: Type.Null(),
    401: ErrorSchema,
    403: ErrorSchema,
    429: ErrorSchema,
  },
  errors: ['unauthenticated', 'forbidden', 'rate_limited'],
  idempotency: 'natural',
  rateLimit: { bucket: 'write', cost: 1 },
  auditBehavior: 'none',
});

function errorBody(code: string, correlationId: string, retryable: boolean): Record<string, unknown> {
  return { code, correlationId, retryable };
}

export function registerAuthRoutes(app: FastifyInstance, pool: pg.Pool): void {
  attachAuthPool(app, pool);

  registerEndpoint(app, API_PREFIX, loginEndpoint, async (request: FastifyRequest, reply: FastifyReply) => {
    const body = request.body as { tenantId: string; email: string; password: string };
    const tenantId = body.tenantId.toLowerCase();

    try {
      const result = await withTenant(pool, tenantId, async (uow) => {
        const user = await authenticateUserPassword(uow, {
          email: body.email,
          password: body.password,
        });
        const issued = await createUserSession(uow, user.id);
        return { user, issued };
      });

      return reply.code(200).send({
        token: result.issued.token,
        expiresAt: result.issued.expiresAt.toISOString(),
        user: {
          id: result.user.id,
          name: result.user.name,
          email: result.user.email,
        },
      });
    } catch (error) {
      if (error instanceof InvalidUserCredentialsError) {
        return reply.code(401).send(errorBody('unauthenticated', request.correlationId, false));
      }
      if (error instanceof InvalidIdentityInputError || error instanceof TenantContextError) {
        return reply.code(400).send(errorBody('invalid_request', request.correlationId, false));
      }
      throw error;
    }
  });

  registerEndpoint(app, API_PREFIX, logoutEndpoint, async (request: FastifyRequest, reply: FastifyReply) => {
    const principal = requirePrincipal(request);
    if (principal.authMode !== 'user_session') {
      return reply.code(403).send(errorBody('forbidden', request.correlationId, false));
    }

    try {
      await withTenant(pool, principal.tenantId, (uow) =>
        revokeUserSession(uow, principal.sessionId),
      );
    } catch (error) {
      if (error instanceof UserSessionNotFoundError) {
        return reply.code(401).send(errorBody('unauthenticated', request.correlationId, false));
      }
      throw error;
    }
    return reply.code(204).send();
  });
}
