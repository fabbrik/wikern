/**
 * The HTTP surface (FR-164, FR-167).
 *
 * Fastify with the TypeBox type provider: TypeBox schemas ARE JSON Schema, so one
 * definition drives request validation, response serialisation, and the OpenAPI
 * document. There is no conversion step, which means the published spec cannot
 * drift from the implementation — FR-164 requires it be "generated from the
 * implementation", not maintained alongside it.
 */

import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import swagger from '@fastify/swagger';
import { type TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import { defineEndpoint, registerEndpoint } from './contract.ts';
import { assertEnforcementWired } from './controls.ts';
import { registerSecurityHeaders } from './security-headers.ts';
import {
  CORRELATION_HEADER,
  TRACEPARENT_HEADER,
  formatTraceparent,
  httpDuration,
  httpRequests,
  registry,
  resolveCorrelationId,
  resolveSpanContext,
  statusClass,
  traceFields,
  type Config,
  type ErrorShape,
  type SpanContext,
} from '@wikern/shared';

export const API_PREFIX = '/api/v1';

/**
 * Minimum elapsed time for ANY not-found response, in milliseconds.
 *
 * FR-212 requires an absent resource and a forbidden one to be indistinguishable
 * — "same status, body, headers, AND timing envelope". Bodies are the easy half.
 * An authorised-but-missing lookup costs a query; an unauthorised one may
 * short-circuit at the permission check and return sooner. That difference is
 * measurable, and a caller can map what exists purely by timing. It is the
 * inference side channel FR-204's suite tests by name.
 *
 * A FIXED FLOOR, not random jitter: jitter averages away over repeated requests,
 * a floor does not — provided it exceeds the slowest legitimate path.
 *
 * Applied ONLY to not-found. Padding successful responses would spend NFR-3's
 * latency budget for nothing.
 *
 * This is a deliberate latency cost. Revisit when OQ-1 sets real NFR targets.
 */
export const NOT_FOUND_FLOOR_MS = 50;

/** The single error shape (architecture, Consistency Conventions). */
function errorBody(code: string, correlationId: string, retryable: boolean): ErrorShape {
  return { code, correlationId, retryable };
}

const ErrorSchema = Type.Object({
  code: Type.String(),
  correlationId: Type.String(),
  retryable: Type.Boolean(),
});

declare module 'fastify' {
  interface FastifyInstance {
    wikern: { readonly allowHeaderTenant: boolean };
  }
  interface FastifyRequest {
    correlationId: string;
    startedAt: number;
    span: SpanContext;
  }
}

/**
 * Convenience for returning a not-found.
 *
 * The timing floor does NOT depend on going through here: it triggers on the
 * response status. An earlier version set a flag on the request, which meant a
 * route returning `reply.code(404)` directly skipped the floor silently — a
 * convention one future route breaks, reopening the side channel invisibly.
 * The status is authoritative and cannot be forgotten.
 */
export function replyNotFound(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return reply.code(404).send(errorBody('not_found', request.correlationId, false));
}

/**
 * Operational endpoints, registered through the contract like every other route.
 *
 * They are `auth: 'public'` because a probe runs before any credential exists,
 * and because a readiness check that requires the auth subsystem cannot report
 * on the auth subsystem. They carry an `ops` rate-limit bucket rather than
 * `read`: a probe every second is normal traffic for these and abuse anywhere
 * else, and sharing the read bucket would let an aggressive probe interval
 * consume a tenant's actual allowance.
 */
export interface OperationalDeps {
  readonly readiness: () => Promise<{ ready: boolean; dependencies: readonly unknown[] }>;
  readonly liveness: () => { status: string; uptimeSeconds: number };
}

export async function buildServer(config: Config, ops?: OperationalDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      // NFR-24: no content, credentials or PII in application logs.
      redact: {
        paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]'],
        remove: true,
      },
    },
  }).withTypeProvider<TypeBoxTypeProvider>();

  app.decorate('wikern', { allowHeaderTenant: config.allowHeaderTenant });

  // NFR-17/NFR-18: registered before anything else so a response cannot escape
  // without them — including errors, 404s and unmatched routes.
  registerSecurityHeaders(app, { production: config.nodeEnv === 'production' });

  // --- correlation and trace context ---------------------------------------
  app.addHook('onRequest', async (request) => {
    request.startedAt = performance.now();
    request.correlationId = resolveCorrelationId(request.headers[CORRELATION_HEADER]);

    // NFR-33: continue the caller's trace, or start one. A malformed header
    // starts a NEW trace rather than being repaired — same posture as the
    // correlation id, and required by the W3C spec.
    request.span = resolveSpanContext(request.headers[TRACEPARENT_HEADER]);

    // Bind to this request's logger so EVERY line carries all three (NFR-32).
    // Correlation id identifies this request; trace id identifies the whole
    // causal operation, which may span several. Both, or a line is unjoinable.
    request.log = request.log.child({
      correlationId: request.correlationId,
      ...traceFields(request.span),
    });
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header(CORRELATION_HEADER, request.correlationId);
    reply.header(TRACEPARENT_HEADER, formatTraceparent(request.span));

    // FR-212 timing floor, enforced SERVER-SIDE before the response leaves.
    // A client-side delay, or a live-region announcement on real completion,
    // would reintroduce the channel through a different door.
    //
    // Keyed on the STATUS, not on a flag: every 404 is padded regardless of which
    // code path produced it, so a route cannot opt out by forgetting a helper.
    if (reply.statusCode === 404) {
      const elapsed = performance.now() - request.startedAt;
      if (elapsed < NOT_FOUND_FLOOR_MS) {
        await new Promise((resolve) => setTimeout(resolve, NOT_FOUND_FLOOR_MS - elapsed));
      }
    }
    return payload;
  });

  // --- one error shape, no exceptions --------------------------------------
  app.setErrorHandler((rawError: unknown, request, reply) => {
    const error = rawError as { statusCode?: number; validation?: unknown; code?: string };
    const status = error.statusCode ?? 500;

    // Validation failures must not leak a different structure than a 500, and
    // must not name the offending field: an error that says "workspaceId is not
    // a valid uuid" tells a prober more than one that says "invalid_request".
    const code =
      error.validation !== undefined ? 'invalid_request' : status >= 500 ? 'internal_error' : (error.code ?? 'error');

    if (status >= 500) {
      // Full detail to the log, never to the caller. No stack, SQL or field
      // values cross the boundary.
      request.log.error({ err: rawError }, 'request failed');
    }

    return reply.code(status).send(errorBody(code, request.correlationId, status >= 500));
  });

  // --- RED metrics (NFR-33) ------------------------------------------------
  //
  // onResponse, not onSend: the duration must include the FR-212 timing floor,
  // or the metric would report the unpadded latency and quietly contradict the
  // guarantee the floor exists to provide.
  //
  // The route TEMPLATE is used as the label, never the resolved URL. A resolved
  // path makes every identifier its own time series — unbounded cardinality,
  // and identifiers published to whatever scrapes /metrics (NFR-24).
  app.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions?.url ?? 'unmatched';
    const labels = { method: request.method, route, status: statusClass(reply.statusCode) };
    httpRequests.inc(labels);
    httpDuration.observe((performance.now() - request.startedAt) / 1000, { route });
  });

  app.setNotFoundHandler((request, reply) => replyNotFound(request, reply));

  // --- generated documentation (FR-164) ------------------------------------
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'wikern',
        version: '1.0.0',
        description:
          'Context governance platform. Every endpoint declares authentication, authorization, ' +
          'schemas, validation, errors, idempotency, rate limits and audit behaviour (FR-167).',
      },
      servers: [{ url: API_PREFIX }],
    },
  });

  // Registered through the contract like every other route — the CI backstop
  // makes no exception for meta endpoints, and neither should this.
  registerEndpoint(
    app,
    API_PREFIX,
    defineEndpoint({
      method: 'GET',
      path: '/openapi.json',
      summary: 'OpenAPI document, generated from the route schemas',
      auth: 'public',
      authorization: 'none',
      response: { 200: Type.Object({}, { additionalProperties: true }) },
      errors: [],
      idempotency: 'natural',
      rateLimit: { bucket: 'read', cost: 1 },
      auditBehavior: 'none',
    }),
    async () => app.swagger(),
  );

  // --- operational surface (FR-265, NFR-33) --------------------------------
  if (ops !== undefined) {
    registerEndpoint(
      app,
      API_PREFIX,
      defineEndpoint({
        method: 'GET',
        path: '/health',
        summary: 'Liveness — is this process itself functioning?',
        auth: 'public',
        authorization: 'none',
        response: {
          200: Type.Object({ status: Type.String(), uptimeSeconds: Type.Number() }),
        },
        errors: [],
        idempotency: 'natural',
        rateLimit: { bucket: 'ops', cost: 1 },
        auditBehavior: 'none',
      }),
      async () => ops.liveness(),
    );

    registerEndpoint(
      app,
      API_PREFIX,
      defineEndpoint({
        method: 'GET',
        path: '/ready',
        summary: 'Readiness — should traffic be routed here right now?',
        auth: 'public',
        authorization: 'none',
        response: {
          200: Type.Object({ ready: Type.Boolean(), dependencies: Type.Array(Type.Any()) }),
          503: Type.Object({ ready: Type.Boolean(), dependencies: Type.Array(Type.Any()) }),
        },
        errors: [],
        idempotency: 'natural',
        rateLimit: { bucket: 'ops', cost: 1 },
        auditBehavior: 'none',
      }),
      async (_request, reply) => {
        const report = await ops.readiness();
        // 503 so a load balancer removes this instance from rotation without
        // the process being killed. A 200 carrying ready:false would be obeyed
        // by nothing.
        return reply.code(report.ready ? 200 : 503).send(report);
      },
    );

    registerEndpoint(
      app,
      API_PREFIX,
      defineEndpoint({
        method: 'GET',
        path: '/metrics',
        summary: 'Prometheus exposition of the RED baseline',
        auth: 'public',
        authorization: 'none',
        response: { 200: Type.String() },
        errors: [],
        idempotency: 'natural',
        rateLimit: { bucket: 'ops', cost: 1 },
        auditBehavior: 'none',
      }),
      async (_request, reply) => reply.type('text/plain; version=0.0.4').send(registry.render()),
    );
  }

  // FR-167: the contract must not certify controls the platform does not apply.
  // Checked here, after every route has registered, and BEFORE the server can
  // accept traffic — the same posture as NFR-34's config validation. A mismatch
  // in either direction (claimed-but-unwired, or wired-but-still-marked-off) is
  // a startup failure rather than a silently green CI run.
  assertEnforcementWired();

  return app;
}

export { ErrorSchema };
