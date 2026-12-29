/**
 * HTTP surface for the framework-neutral wiki loop.
 *
 * Every handler delegates to `@waiqi/wiki` inside one tenant-scoped unit of
 * work: the API owns transport and contract concerns (validation, idempotency,
 * rate limits, error shape) but never writes domain tables directly. The domain
 * modules emit their own audit events and preserve append-only history and
 * provenance.
 */

import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { withTenant, type UnitOfWork } from '@waiqi/shared';
import { InvalidSourceError, SourceNotFoundError, type Source } from '@waiqi/ingestion';
import {
  InvalidPageError,
  PageNotFoundError,
  SlugConflictError,
  StaleEditError,
  type PageVersion,
} from '@waiqi/knowledge';
import {
  InvalidWikiInputError,
  ingestWikiSource,
  queryWiki,
  saveDiscovery,
  updateWikiFromSource,
  type Citation,
} from '@waiqi/wiki';
import { API_PREFIX, ErrorSchema, replyNotFound } from '../server.ts';
import { defineEndpoint, registerEndpoint } from '../contract.ts';
import { resolveTenant } from '../tenant-context.ts';
import { lookupIdempotent, readKey, storeIdempotent } from '../idempotency.ts';

const SourceSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  title: Type.String(),
  contentType: Type.String(),
  uri: Type.Union([Type.String(), Type.Null()]),
  contentDigest: Type.String(),
  createdAt: Type.String(),
});

const SourceResultSchema = Type.Object({
  created: Type.Boolean(),
  source: SourceSchema,
});

const PageSchema = Type.Object({
  pageId: Type.String({ format: 'uuid' }),
  slug: Type.String(),
  versionId: Type.String({ format: 'uuid' }),
  versionNumber: Type.Integer(),
  title: Type.String(),
  body: Type.String(),
  contentDigest: Type.String(),
  parentVersionId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  authorType: Type.Union([Type.Literal('human'), Type.Literal('agent'), Type.Literal('system')]),
  authorId: Type.String({ format: 'uuid' }),
  createdAt: Type.String(),
});

const UpdateWikiResultSchema = Type.Object({
  source: Type.Object({
    id: Type.String({ format: 'uuid' }),
    title: Type.String(),
    contentDigest: Type.String(),
  }),
  page: PageSchema,
  created: Type.Boolean(),
  updated: Type.Boolean(),
  alreadyApplied: Type.Boolean(),
  synthesizer: Type.String(),
  links: Type.Array(Type.Object({ toSlug: Type.String(), relation: Type.String() })),
  unresolvedLinks: Type.Array(Type.String()),
});

const CitationSchema = Type.Object({
  index: Type.Integer(),
  pageId: Type.String({ format: 'uuid' }),
  slug: Type.String(),
  title: Type.String(),
  versionId: Type.String({ format: 'uuid' }),
  versionNumber: Type.Integer(),
  score: Type.Number(),
  snippet: Type.Union([Type.String(), Type.Null()]),
  lexicalRank: Type.Union([Type.Integer(), Type.Null()]),
  semanticRank: Type.Union([Type.Integer(), Type.Null()]),
  body: Type.String(),
});

const QueryWikiResultSchema = Type.Object({
  query: Type.String(),
  mode: Type.Union([Type.Literal('hybrid'), Type.Literal('lexical'), Type.Literal('semantic')]),
  degradedReason: Type.Union([Type.String(), Type.Null()]),
  receiptId: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  citations: Type.Array(CitationSchema),
});

const SaveDiscoveryResultSchema = Type.Object({
  page: PageSchema,
  created: Type.Boolean(),
  updated: Type.Boolean(),
});

const IdempotencyErrorResponses = {
  400: ErrorSchema,
  401: ErrorSchema,
  409: ErrorSchema,
} as const;

const WIKI_SECURITY = {
  auth: 'session',
  idempotency: 'key-required',
  // Input validation and replay safety are enforced by the contract; audit
  // events for source/page mutations are emitted by the domain modules inside
  // the same transaction, not duplicated here.
  auditBehavior: 'none',
  errors: [
    'invalid_request',
    'unauthenticated',
    'idempotency_key_required',
    'idempotency_key_reuse',
  ],
} as const;

export const ingestSourceEndpoint = defineEndpoint({
  method: 'POST',
  path: '/wiki/sources',
  summary: 'Preserve a raw source document for later synthesis',
  ...WIKI_SECURITY,
  authorization: { action: 'wiki.source.ingest', resourceType: 'source' },
  body: Type.Object(
    {
      title: Type.String({ minLength: 1, maxLength: 500 }),
      content: Type.String({ minLength: 1, maxLength: 1_000_000 }),
      contentType: Type.Optional(Type.String({ minLength: 1, maxLength: 255 })),
      uri: Type.Optional(Type.String({ minLength: 1, maxLength: 2048 })),
    },
    { additionalProperties: false },
  ),
  response: { 200: SourceResultSchema, 201: SourceResultSchema, ...IdempotencyErrorResponses },
  rateLimit: { bucket: 'write', cost: 5 },
});

export const updateWikiEndpoint = defineEndpoint({
  method: 'POST',
  path: '/wiki/sources/:sourceId/update',
  summary: 'Synthesize a wiki page from a stored source and append a version',
  ...WIKI_SECURITY,
  authorization: { action: 'wiki.source.apply', resourceType: 'page' },
  params: Type.Object({ sourceId: Type.String({ format: 'uuid' }) }),
  body: Type.Object(
    { slug: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })) },
    { additionalProperties: false },
  ),
  response: {
    200: UpdateWikiResultSchema,
    201: UpdateWikiResultSchema,
    404: ErrorSchema,
    ...IdempotencyErrorResponses,
  },
  errors: [...WIKI_SECURITY.errors, 'not_found', 'stale_edit', 'slug_conflict'],
  rateLimit: { bucket: 'write', cost: 5 },
});

export const queryWikiEndpoint = defineEndpoint({
  method: 'POST',
  path: '/wiki/query',
  summary: 'Search the wiki and return version-pinned citations plus a receipt id',
  ...WIKI_SECURITY,
  authorization: { action: 'wiki.query', resourceType: 'page' },
  body: Type.Object(
    {
      query: Type.String({ minLength: 1, pattern: '\\S' }),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
    },
    { additionalProperties: false },
  ),
  response: { 200: QueryWikiResultSchema, ...IdempotencyErrorResponses },
  rateLimit: { bucket: 'read', cost: 1 },
});

export const saveDiscoveryEndpoint = defineEndpoint({
  method: 'POST',
  path: '/wiki/discoveries',
  summary: 'Save a finding as a new or updated versioned page',
  ...WIKI_SECURITY,
  authorization: { action: 'wiki.discovery.save', resourceType: 'page' },
  body: Type.Object(
    {
      slug: Type.String({ minLength: 1, maxLength: 200, pattern: '^[a-z0-9][a-z0-9_-]*$' }),
      title: Type.String({ minLength: 1, maxLength: 500 }),
      body: Type.String({ minLength: 1 }),
      expectedVersionId: Type.Optional(Type.String({ format: 'uuid' })),
    },
    { additionalProperties: false },
  ),
  response: { 200: SaveDiscoveryResultSchema, 201: SaveDiscoveryResultSchema, ...IdempotencyErrorResponses },
  errors: [...WIKI_SECURITY.errors, 'stale_edit', 'slug_conflict'],
  rateLimit: { bucket: 'write', cost: 5 },
});

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function serializeSource(source: Source): Record<string, unknown> {
  return {
    id: source.id,
    title: source.title,
    contentType: source.contentType,
    uri: source.uri,
    contentDigest: source.contentDigest,
    createdAt: iso(source.createdAt),
  };
}

function serializePage(page: PageVersion): Record<string, unknown> {
  return {
    pageId: page.pageId,
    slug: page.slug,
    versionId: page.versionId,
    versionNumber: page.versionNumber,
    title: page.title,
    body: page.body,
    contentDigest: page.contentDigest,
    parentVersionId: page.parentVersionId,
    authorType: page.authorType,
    authorId: page.authorId,
    createdAt: iso(page.createdAt),
  };
}

function serializeCitation(citation: Citation): Record<string, unknown> {
  return {
    index: citation.index,
    pageId: citation.pageId,
    slug: citation.slug,
    title: citation.title,
    versionId: citation.versionId,
    versionNumber: citation.versionNumber,
    score: citation.score,
    snippet: citation.snippet,
    lexicalRank: citation.lexicalRank,
    semanticRank: citation.semanticRank,
    body: citation.body,
  };
}

function errorBody(code: string, correlationId: string, retryable: boolean): Record<string, unknown> {
  return { code, correlationId, retryable };
}

/**
 * Map domain errors to the API's single error shape without leaking messages
 * (which can contain internal ids) or turning expected conflicts into 500s.
 */
function replyForDomainError(error: unknown, request: FastifyRequest, reply: FastifyReply): FastifyReply {
  if (
    error instanceof InvalidWikiInputError ||
    error instanceof InvalidSourceError ||
    error instanceof InvalidPageError
  ) {
    return reply.code(400).send(errorBody('invalid_request', request.correlationId, false));
  }
  if (error instanceof SourceNotFoundError || error instanceof PageNotFoundError) {
    return replyNotFound(request, reply);
  }
  if (error instanceof StaleEditError) {
    return reply.code(409).send(errorBody('stale_edit', request.correlationId, false));
  }
  if (error instanceof SlugConflictError) {
    return reply.code(409).send(errorBody('slug_conflict', request.correlationId, false));
  }
  throw error;
}

interface IdempotentResult {
  readonly statusCode: number;
  readonly body: unknown;
}

/**
 * Run an idempotent unit of work. The stored response commits in the same
 * transaction as the effect, so a crash cannot leave a key without its effect
 * or vice versa. Replays return the original status and body; reusing a key
 * with different content is rejected.
 */
async function executeIdempotent(
  pool: pg.Pool,
  tenantId: string,
  key: string,
  request: FastifyRequest,
  reply: FastifyReply,
  run: (uow: UnitOfWork) => Promise<IdempotentResult>,
): Promise<FastifyReply> {
  const prior = await lookupIdempotent(pool, tenantId, key, request);
  if (prior === 'mismatch') {
    return reply
      .code(409)
      .send(errorBody('idempotency_key_reuse', request.correlationId, false));
  }
  if (prior !== undefined) return reply.code(prior.statusCode).send(prior.body);

  try {
    const result = await withTenant(pool, tenantId, async (uow) => {
      const outcome = await run(uow);
      await storeIdempotent(uow, key, request, outcome);
      return outcome;
    });
    return reply.code(result.statusCode).send(result.body);
  } catch (error) {
    return replyForDomainError(error, request, reply);
  }
}

function missingKeyReply(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return reply
    .code(400)
    .send(errorBody('idempotency_key_required', request.correlationId, false));
}

function readTenantAndKey(
  request: FastifyRequest,
  reply: FastifyReply,
): { tenantId: string; key: string } | FastifyReply {
  const tenantId = resolveTenant(request, reply);
  if (tenantId === undefined) return reply;

  const key = readKey(request, reply);
  if (key === undefined) return reply;
  if (key === 'missing') return missingKeyReply(request, reply);

  return { tenantId, key };
}

function isFastifyReply(value: { tenantId: string; key: string } | FastifyReply): value is FastifyReply {
  return !('tenantId' in value);
}

export function registerWikiRoutes(app: FastifyInstance, pool: pg.Pool): void {
  registerEndpoint(
    app,
    API_PREFIX,
    ingestSourceEndpoint,
    async (request, reply) => {
      const auth = readTenantAndKey(request, reply);
      if (isFastifyReply(auth)) return auth;

      const body = request.body as {
        title: string;
        content: string;
        contentType?: string;
        uri?: string;
      };

      return executeIdempotent(pool, auth.tenantId, auth.key, request, reply, async (uow) => {
        const result = await ingestWikiSource(uow, {
          title: body.title,
          content: body.content,
          ...(body.contentType !== undefined ? { contentType: body.contentType } : {}),
          ...(body.uri !== undefined ? { uri: body.uri } : {}),
        });
        return {
          statusCode: result.created ? 201 : 200,
          body: { created: result.created, source: serializeSource(result.source) },
        };
      });
    },
  );

  registerEndpoint(
    app,
    API_PREFIX,
    updateWikiEndpoint,
    async (request, reply) => {
      const auth = readTenantAndKey(request, reply);
      if (isFastifyReply(auth)) return auth;

      const { sourceId } = request.params as { sourceId: string };
      const body = request.body as { slug?: string };

      return executeIdempotent(pool, auth.tenantId, auth.key, request, reply, async (uow) => {
        const result = await updateWikiFromSource(uow, {
          sourceId,
          ...(body.slug !== undefined ? { slug: body.slug } : {}),
        });
        return {
          statusCode: result.created ? 201 : 200,
          body: {
            source: {
              id: result.source.id,
              title: result.source.title,
              contentDigest: result.source.contentDigest,
            },
            page: serializePage(result.page),
            created: result.created,
            updated: result.updated,
            alreadyApplied: result.alreadyApplied,
            synthesizer: result.synthesizer,
            links: result.links,
            unresolvedLinks: result.unresolvedLinks,
          },
        };
      });
    },
  );

  registerEndpoint(
    app,
    API_PREFIX,
    queryWikiEndpoint,
    async (request, reply) => {
      const auth = readTenantAndKey(request, reply);
      if (isFastifyReply(auth)) return auth;

      const body = request.body as { query: string; limit?: number };

      return executeIdempotent(pool, auth.tenantId, auth.key, request, reply, async (uow) => {
        const result = await queryWiki(uow, {
          query: body.query,
          ...(body.limit !== undefined ? { limit: body.limit } : {}),
        });
        return {
          statusCode: 200,
          body: {
            query: result.query,
            mode: result.mode,
            degradedReason: result.degradedReason,
            receiptId: result.receiptId,
            citations: result.citations.map(serializeCitation),
          },
        };
      });
    },
  );

  registerEndpoint(
    app,
    API_PREFIX,
    saveDiscoveryEndpoint,
    async (request, reply) => {
      const auth = readTenantAndKey(request, reply);
      if (isFastifyReply(auth)) return auth;

      const body = request.body as {
        slug: string;
        title: string;
        body: string;
        expectedVersionId?: string;
      };

      return executeIdempotent(pool, auth.tenantId, auth.key, request, reply, async (uow) => {
        const result = await saveDiscovery(uow, {
          slug: body.slug,
          title: body.title,
          body: body.body,
          ...(body.expectedVersionId !== undefined ? { expectedVersionId: body.expectedVersionId } : {}),
        });
        return {
          statusCode: result.created ? 201 : 200,
          body: { page: serializePage(result.page), created: result.created, updated: result.updated },
        };
      });
    },
  );
}
