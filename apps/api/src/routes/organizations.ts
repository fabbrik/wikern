/**
 * A minimal endpoint set proving the contract end to end.
 *
 * FR-165's core endpoints arrive with the domains that back them; these exist so
 * the contract, the error shape, FR-212's uniformity and idempotency are exercised
 * against real tenant-scoped data rather than asserted.
 */

import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import type pg from 'pg';
import { withTenant, audit } from '@waiqi/shared';
import { API_PREFIX, ErrorSchema, replyNotFound } from '../server.ts';
import { defineEndpoint, registerEndpoint } from '../contract.ts';
import { resolveTenant } from '../tenant-context.ts';
import { lookupIdempotent, storeIdempotent, readKey } from '../idempotency.ts';

const OrganizationSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  name: Type.String(),
  createdAt: Type.String(),
});

export const getOrganization = defineEndpoint({
  method: 'GET',
  path: '/organizations/:id',
  summary: 'Read one organization',
  auth: 'session',
  authorization: { action: 'organization.read', resourceType: 'organization' },
  params: Type.Object({ id: Type.String({ format: 'uuid' }) }),
  response: { 200: OrganizationSchema, 404: ErrorSchema },
  errors: ['not_found', 'unauthenticated'],
  idempotency: 'natural',
  rateLimit: { bucket: 'read', cost: 1 },
  auditBehavior: 'none',
});

export const createOrganization = defineEndpoint({
  method: 'POST',
  path: '/organizations',
  summary: 'Create an organization',
  auth: 'session',
  authorization: { action: 'organization.create', resourceType: 'organization' },
  body: Type.Object({ name: Type.String({ minLength: 1, maxLength: 200 }) }),
  response: { 201: OrganizationSchema, 400: ErrorSchema, 409: ErrorSchema },
  errors: ['invalid_request', 'unauthenticated', 'idempotency_key_required', 'idempotency_key_reuse'],
  idempotency: 'key-required',
  rateLimit: { bucket: 'write', cost: 5 },
  auditBehavior: { action: 'organization.created', resourceType: 'organization' },
});

interface OrgRow {
  id: string;
  name: string;
  created_at: Date;
}

export function registerOrganizationRoutes(app: FastifyInstance, pool: pg.Pool): void {
  registerEndpoint(app, API_PREFIX, getOrganization,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const tenantId = resolveTenant(request, reply);
      if (tenantId === undefined) return reply;

      const { id } = request.params as { id: string };

      const row = await withTenant(pool, tenantId, async (uow) => {
        const result = (await uow.client.query(
          'SELECT id, name, created_at FROM organizations WHERE id = $1;',
          [id],
        )) as { rows: OrgRow[] };
        return result.rows[0];
      });

      // RLS already made another tenant's row invisible, so "restricted" and
      // "absent" arrive here as the same empty result — which is the point.
      // Both route through replyNotFound so the timing floor applies to each.
      if (row === undefined) return replyNotFound(request, reply);

      return reply.code(200).send({ id: row.id, name: row.name, createdAt: row.created_at.toISOString() });
    },
  );

  registerEndpoint(app, API_PREFIX, createOrganization,
    async (request: FastifyRequest, reply: FastifyReply) => {
      const tenantId = resolveTenant(request, reply);
      if (tenantId === undefined) return reply;

      // FR-167: this endpoint declares `idempotency: 'key-required'`, so the
      // key is mandatory and a replay must return the ORIGINAL response.
      const key = readKey(request, reply);
      if (key === undefined) return reply;
      if (key === 'missing') {
        return reply
          .code(400)
          .send({ code: 'idempotency_key_required', correlationId: request.correlationId, retryable: false });
      }

      const prior = await lookupIdempotent(pool, tenantId, key, request);
      if (prior === 'mismatch') {
        // Same key, different content: a caller bug, not a retry. Replaying the
        // original would answer a question that was not asked.
        return reply
          .code(409)
          .send({ code: 'idempotency_key_reuse', correlationId: request.correlationId, retryable: false });
      }
      if (prior !== undefined) return reply.code(prior.statusCode).send(prior.body);

      const { name } = request.body as { name: string };

      const body = await withTenant(pool, tenantId, async (uow) => {
        // Only ever creates within the caller's own tenant: the organization IS
        // the tenant boundary, and the CHECK constraint from Story 1.2 enforces
        // tenant_id = id.
        const result = (await uow.client.query(
          `INSERT INTO organizations (id, tenant_id, name) VALUES ($1, $1, $2)
           RETURNING id, name, created_at;`,
          [tenantId, name],
        )) as { rows: OrgRow[] };

        const auditBehavior = createOrganization.auditBehavior;
        if (auditBehavior !== 'none') {
          await audit(uow, {
            actorType: 'system',
            actorId: 'system',
            action: auditBehavior.action,
            resourceType: auditBehavior.resourceType,
            resourceId: tenantId,
            changedFields: ['name'],
            correlationId: request.correlationId,
          });
        }
        const created = result.rows[0];
        if (created === undefined) return undefined;

        const response = {
          id: created.id,
          name: created.name,
          createdAt: created.created_at.toISOString(),
        };

        // Inside the SAME unit of work as the effect. Storing the key afterwards
        // leaves a window where a crash duplicates the effect on retry.
        await storeIdempotent(uow, key, request, { statusCode: 201, body: response });
        return response;
      });

      if (body === undefined) return replyNotFound(request, reply);
      return reply.code(201).send(body);
    },
  );
}
