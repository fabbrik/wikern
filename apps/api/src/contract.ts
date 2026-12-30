/**
 * The endpoint contract (FR-167).
 *
 * FR-167 requires EIGHT dimensions on every endpoint: authentication,
 * authorization, request and response schemas, validation, error responses,
 * idempotency, rate limits, and audit behaviour.
 *
 * A checklist in a document gets skipped by endpoint thirty. Every field below is
 * REQUIRED, so omitting one is a compile error rather than a review finding —
 * the same move that makes `emit()` and `audit()` impossible to call wrongly.
 *
 * `auth` and `authorization` are enforced in the preHandler below: protected
 * routes resolve a bearer credential (or gated dev header fallback) through
 * `authorizeContractRequest`, which checks the declared authorization action
 * against the resolved effective permission set. Handlers read the resolved
 * principal rather than re-authenticating.
 */

import type { TSchema } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteHandlerMethod } from 'fastify';
import { authorizeContractRequest } from './auth.ts';
import { registerEnforcement } from './controls.ts';
import { currentRateLimitStore, enforce, principalFor } from './rate-limit.ts';
import { IDEMPOTENCY_HEADER } from './idempotency.ts';

export type AuthMode = 'public' | 'session' | 'api-key' | 'agent';

/**
 * What the effective permission set must permit (AD-1).
 * `none` is only legitimate for genuinely public endpoints.
 * `authenticated` requires only a valid resolved principal; handlers narrow the
 * principal type where needed (for example logout requires a user session).
 */
export type AuthorizationRule =
  | 'none'
  | 'authenticated'
  | { readonly action: string; readonly resourceType: string };

/**
 * `natural`        — the operation is inherently idempotent (reads, PUT of a full resource)
 * `key-required`   — unsafe and non-idempotent; requires an Idempotency-Key
 * `not-applicable` — no state change is possible
 * `not-required`   — unsafe but duplicate execution is acceptable and the response
 *                    must NOT be stored for replay (login returns a one-time secret)
 */
export type IdempotencyMode = 'natural' | 'key-required' | 'not-applicable' | 'not-required';

export type AuditBehavior = 'none' | { readonly action: string; readonly resourceType: string };

export interface RateLimitRule {
  /** Bucket name; endpoints sharing a bucket share a budget. */
  readonly bucket: string;
  /** Relative cost of one call. Enforcement arrives in Story 1.7. */
  readonly cost: number;
}

export interface EndpointContract<TRequestBody extends TSchema | undefined = undefined> {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path relative to /api/v1. */
  readonly path: string;
  readonly summary: string;
  readonly auth: AuthMode;
  readonly authorization: AuthorizationRule;
  readonly params?: TSchema;
  readonly querystring?: TSchema;
  readonly body?: TRequestBody;
  /** Response schema per status code. */
  readonly response: Readonly<Record<number, TSchema>>;
  /** Error codes this endpoint can return, for the generated documentation. */
  readonly errors: readonly string[];
  readonly idempotency: IdempotencyMode;
  readonly rateLimit: RateLimitRule;
  readonly auditBehavior: AuditBehavior;
}

/**
 * Identity function whose only job is to force the contract's shape at the call
 * site. Every field is required, so a missing dimension fails to compile.
 */
export function defineEndpoint<T extends TSchema | undefined = undefined>(
  contract: EndpointContract<T>,
): EndpointContract<T> {
  return contract;
}

/**
 * Register a route DERIVED from its contract.
 *
 * The contract is not documentation that sits beside the route — it *is* the
 * route. Method, path, and schemas all come from it, so a registration cannot
 * drift from its declared contract, and a route cannot exist without one.
 *
 * `defineEndpoint` alone only guaranteed that a contract *object* was complete;
 * nothing bound it to registration, so a route could be added with no contract at
 * all. That is the "documents without enforcing" pattern this codebase has been
 * bitten by three times. The CI check in `check-architecture.ts` is the backstop:
 * a direct `app.get(...)` in the API package fails the build.
 */
export function registerEndpoint<T extends TSchema | undefined = undefined>(
  app: FastifyInstance,
  prefix: string,
  contract: EndpointContract<T>,
  handler: RouteHandlerMethod,
): void {
  const schema: Record<string, unknown> = {
    summary: contract.summary,
    response: contract.response,
  };
  if (contract.params !== undefined) schema['params'] = contract.params;
  if (contract.querystring !== undefined) schema['querystring'] = contract.querystring;
  if (contract.body !== undefined) schema['body'] = contract.body;

  // Attaching the schema IS the validation enforcement, so the claim is
  // registered from the line that makes it true.
  registerEnforcement('validation');

  // `idempotency: 'key-required'` is enforced here too, for the same reason as
  // the rate limit: the handler-level check that used to do this was a
  // convention, and every control in this codebase that relied on a convention
  // has eventually been forgotten by one route. The REPLAY lookup still belongs
  // to the handler — it needs the unit of work that carries the effect — but
  // whether a key is required at all is a property of the contract, so the
  // contract enforces it.
  registerEnforcement('idempotency');

  app.route({
    method: contract.method,
    url: `${prefix}${contract.path}`,
    schema,
    // FR-168: the declared limit is applied HERE, from the contract, for every
    // route — never by the handler. A handler-level call is a convention, and a
    // convention is what let Story 1.6 ship `rateLimit` on every endpoint while
    // enforcing none of it.
    preHandler: async (request: FastifyRequest, reply: FastifyReply) => {
      // Login uses a dedicated auth bucket keyed by the peer address, not the
      // caller-controlled tenant header, so rotating headers cannot bypass it.
      const rateScope =
        contract.rateLimit.bucket === 'auth'
          ? `ip:${request.ip}`
          : principalFor(request as unknown as { headers: Record<string, unknown>; ip: string });
      const allowed = await enforce(request, reply, {
        store: currentRateLimitStore(),
        tenantId: rateScope,
        rule: contract.rateLimit,
      });
      if (!allowed) return reply;

      if (contract.auth !== 'public') {
        const pool = request.server.wikernAuthPool;
        if (pool === undefined) {
          throw new Error('authentication pool is not configured for protected routes');
        }
        const authorized = await authorizeContractRequest(pool, request, reply, contract.authorization);
        if (!authorized) return reply;
      }

      if (contract.idempotency === 'key-required') {
        const key = request.headers[IDEMPOTENCY_HEADER];
        if (typeof key !== 'string' || key.length === 0) {
          return reply.code(400).send({
            code: 'idempotency_key_required',
            correlationId: request.correlationId,
            retryable: false,
          });
        }
      }
      return undefined;
    },
    handler,
  });
}
