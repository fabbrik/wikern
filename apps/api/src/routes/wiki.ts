/**
 * HTTP surface for the framework-neutral wiki loop.
 *
 * Every handler delegates to `@wikern/wiki` inside one tenant-scoped unit of
 * work: the API owns transport and contract concerns (validation, idempotency,
 * rate limits, error shape) but never writes domain tables directly. The domain
 * modules emit their own audit events and preserve append-only history and
 * provenance.
 */

import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { withTenant, type UnitOfWork } from '@wikern/shared';
import {
  InvalidSourceError,
  SourceNotFoundError,
  listSources,
  sourcesForPage,
  type SourceSummary,
} from '@wikern/ingestion';
import {
  InvalidPageError,
  MAX_LINK_DEPTH,
  PageNotFoundError,
  SlugConflictError,
  StaleEditError,
  backlinks,
  listPages,
  outboundLinks,
  pageHistory,
  readPage,
  readVersion,
  traverse,
  type Backlink,
  type HistoryEntry,
  type Link,
  type PageSummary,
  type PageVersion,
  type ReachablePage,
} from '@wikern/knowledge';
import {
  ReceiptNotFoundError,
  readReceipt,
  type ReceiptHit,
  type RetrievalReceipt,
} from '@wikern/retrieval';
import {
  InvalidWikiInputError,
  ingestWikiSource,
  queryWiki,
  saveDiscovery,
  updateWikiFromSource,
  type Citation,
  type WikiActor,
} from '@wikern/wiki';
import { API_PREFIX, ErrorSchema, replyNotFound } from '../server.ts';
import { defineEndpoint, registerEndpoint } from '../contract.ts';
import { attachAuthPool, requirePrincipal, type RequestPrincipal } from '../auth.ts';
import { readKey, runIdempotent } from '../idempotency.ts';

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

const SlugSchema = Type.String({
  minLength: 1,
  maxLength: 200,
  pattern: '^[a-z0-9][a-z0-9_-]*$',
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

const PageSummarySchema = Type.Object({
  pageId: Type.String({ format: 'uuid' }),
  slug: Type.String(),
  versionId: Type.String({ format: 'uuid' }),
  versionNumber: Type.Integer(),
  title: Type.String(),
  updatedAt: Type.String(),
});

const ListPagesResultSchema = Type.Object({
  pages: Type.Array(PageSummarySchema),
});

const LinkSchema = Type.Object({
  toSlug: Type.String(),
  relation: Type.String(),
  createdAt: Type.String(),
});

const BacklinkSchema = Type.Object({
  fromPageId: Type.String({ format: 'uuid' }),
  fromSlug: Type.String(),
  fromVersionId: Type.String({ format: 'uuid' }),
  fromVersionNumber: Type.Integer(),
  relation: Type.String(),
  isCurrent: Type.Boolean(),
});

const PageDetailSchema = Type.Composite([
  PageSchema,
  Type.Object({
    sources: Type.Array(SourceSchema),
    links: Type.Array(LinkSchema),
    backlinks: Type.Array(BacklinkSchema),
  }),
]);

const SearchModeSchema = Type.Union([
  Type.Literal('hybrid'),
  Type.Literal('lexical'),
  Type.Literal('semantic'),
]);

const ReceiptHitSchema = Type.Object({
  rank: Type.Integer(),
  versionId: Type.String({ format: 'uuid' }),
  slug: Type.String(),
  title: Type.String(),
  versionNumber: Type.Integer(),
  score: Type.Number(),
  lexicalRank: Type.Union([Type.Integer(), Type.Null()]),
  semanticRank: Type.Union([Type.Integer(), Type.Null()]),
});

const ReceiptSchema = Type.Object({
  id: Type.String({ format: 'uuid' }),
  query: Type.String(),
  mode: SearchModeSchema,
  degradedReason: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
  hits: Type.Array(ReceiptHitSchema),
});

const ListSourcesResultSchema = Type.Object({
  sources: Type.Array(SourceSchema),
});

const HistoryEntrySchema = Type.Object({
  versionId: Type.String({ format: 'uuid' }),
  versionNumber: Type.Integer(),
  title: Type.String(),
  contentDigest: Type.String(),
  authorType: Type.Union([Type.Literal('human'), Type.Literal('agent'), Type.Literal('system')]),
  authorId: Type.String({ format: 'uuid' }),
  createdAt: Type.String(),
});

const PageHistoryResultSchema = Type.Object({
  versions: Type.Array(HistoryEntrySchema),
});

const ReachablePageSchema = Type.Object({
  pageId: Type.String({ format: 'uuid' }),
  slug: Type.String(),
  depth: Type.Integer(),
});

const PageReachableResultSchema = Type.Object({
  pages: Type.Array(ReachablePageSchema),
});

const LimitQuerySchema = Type.Object(
  { limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 500 })) },
  { additionalProperties: false },
);

const DepthQuerySchema = Type.Object(
  { depth: Type.Optional(Type.Integer({ minimum: 0, maximum: MAX_LINK_DEPTH })) },
  { additionalProperties: false },
);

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
  mode: SearchModeSchema,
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
  403: ErrorSchema,
  409: ErrorSchema,
} as const;

const ListReadErrorResponses = {
  400: ErrorSchema,
  401: ErrorSchema,
  403: ErrorSchema,
} as const;

const DetailReadErrorResponses = {
  400: ErrorSchema,
  401: ErrorSchema,
  403: ErrorSchema,
  404: ErrorSchema,
} as const;

const WIKI_READ_BASE = {
  auth: 'session',
  idempotency: 'natural',
  auditBehavior: 'none',
  rateLimit: { bucket: 'read', cost: 1 },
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
    'forbidden',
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
      slug: SlugSchema,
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

export const listPagesEndpoint = defineEndpoint({
  method: 'GET',
  path: '/wiki/pages',
  summary: 'List current wiki pages, most recently updated first',
  ...WIKI_READ_BASE,
  authorization: { action: 'wiki.page.list', resourceType: 'page' },
  querystring: LimitQuerySchema,
  response: { 200: ListPagesResultSchema, ...ListReadErrorResponses },
  errors: ['invalid_request', 'forbidden', 'unauthenticated'],
});

export const readPageEndpoint = defineEndpoint({
  method: 'GET',
  path: '/wiki/pages/:slug',
  summary: 'Read the current page by slug with its sources, links and backlinks',
  ...WIKI_READ_BASE,
  authorization: { action: 'wiki.page.read', resourceType: 'page' },
  params: Type.Object({ slug: SlugSchema }),
  response: { 200: PageDetailSchema, ...DetailReadErrorResponses },
  errors: ['invalid_request', 'forbidden', 'unauthenticated', 'not_found'],
});

export const pageHistoryEndpoint = defineEndpoint({
  method: 'GET',
  path: '/wiki/pages/:slug/history',
  summary: 'List a page version history, newest first, without bodies',
  ...WIKI_READ_BASE,
  authorization: { action: 'wiki.page.history', resourceType: 'page' },
  params: Type.Object({ slug: SlugSchema }),
  querystring: LimitQuerySchema,
  response: { 200: PageHistoryResultSchema, ...DetailReadErrorResponses },
  errors: ['invalid_request', 'forbidden', 'unauthenticated', 'not_found'],
});

export const pageReachableEndpoint = defineEndpoint({
  method: 'GET',
  path: '/wiki/pages/:slug/reachable',
  summary: 'List pages reachable from a page via current-version links up to depth',
  ...WIKI_READ_BASE,
  authorization: { action: 'wiki.page.traverse', resourceType: 'page' },
  params: Type.Object({ slug: SlugSchema }),
  querystring: DepthQuerySchema,
  response: { 200: PageReachableResultSchema, ...DetailReadErrorResponses },
  errors: ['invalid_request', 'forbidden', 'unauthenticated', 'not_found'],
});

export const readVersionEndpoint = defineEndpoint({
  method: 'GET',
  path: '/wiki/versions/:versionId',
  summary: 'Read one exact immutable page version by id',
  ...WIKI_READ_BASE,
  authorization: { action: 'wiki.version.read', resourceType: 'page_version' },
  params: Type.Object({ versionId: Type.String({ format: 'uuid' }) }),
  response: { 200: PageSchema, ...DetailReadErrorResponses },
  errors: ['invalid_request', 'forbidden', 'unauthenticated', 'not_found'],
});

export const listSourcesEndpoint = defineEndpoint({
  method: 'GET',
  path: '/wiki/sources',
  summary: 'List preserved source documents without their content bodies, newest first',
  ...WIKI_READ_BASE,
  authorization: { action: 'wiki.source.list', resourceType: 'source' },
  querystring: LimitQuerySchema,
  response: { 200: ListSourcesResultSchema, ...ListReadErrorResponses },
  errors: ['invalid_request', 'forbidden', 'unauthenticated'],
});

export const readReceiptEndpoint = defineEndpoint({
  method: 'GET',
  path: '/wiki/receipts/:receiptId',
  summary: 'Read a retrieval receipt and the exact ordered versions it recorded',
  ...WIKI_READ_BASE,
  authorization: { action: 'wiki.receipt.read', resourceType: 'retrieval_receipt' },
  params: Type.Object({ receiptId: Type.String({ format: 'uuid' }) }),
  response: { 200: ReceiptSchema, ...DetailReadErrorResponses },
  errors: ['invalid_request', 'forbidden', 'unauthenticated', 'not_found'],
});

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function serializeSource(source: SourceSummary): Record<string, unknown> {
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

function serializePageSummary(page: PageSummary): Record<string, unknown> {
  return {
    pageId: page.pageId,
    slug: page.slug,
    versionId: page.versionId,
    versionNumber: page.versionNumber,
    title: page.title,
    updatedAt: iso(page.updatedAt),
  };
}

function serializeLink(link: Link): Record<string, unknown> {
  return {
    toSlug: link.toSlug,
    relation: link.relation,
    createdAt: iso(link.createdAt),
  };
}

function serializeBacklink(link: Backlink): Record<string, unknown> {
  return {
    fromPageId: link.fromPageId,
    fromSlug: link.fromSlug,
    fromVersionId: link.fromVersionId,
    fromVersionNumber: link.fromVersionNumber,
    relation: link.relation,
    isCurrent: link.isCurrent,
  };
}

function serializeHistoryEntry(entry: HistoryEntry): Record<string, unknown> {
  return {
    versionId: entry.versionId,
    versionNumber: entry.versionNumber,
    title: entry.title,
    contentDigest: entry.contentDigest,
    authorType: entry.authorType,
    authorId: entry.authorId,
    createdAt: iso(entry.createdAt),
  };
}

function serializeReachablePage(page: ReachablePage): Record<string, unknown> {
  return {
    pageId: page.pageId,
    slug: page.slug,
    depth: page.depth,
  };
}

function serializeReceipt(receipt: RetrievalReceipt): Record<string, unknown> {
  return {
    id: receipt.id,
    query: receipt.query,
    mode: receipt.mode,
    degradedReason: receipt.degradedReason,
    createdAt: iso(receipt.createdAt),
    hits: receipt.hits.map((hit: ReceiptHit) => ({
      rank: hit.rank,
      versionId: hit.versionId,
      slug: hit.slug,
      title: hit.title,
      versionNumber: hit.versionNumber,
      score: hit.score,
      lexicalRank: hit.lexicalRank,
      semanticRank: hit.semanticRank,
    })),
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
  if (
    error instanceof SourceNotFoundError ||
    error instanceof PageNotFoundError ||
    error instanceof ReceiptNotFoundError
  ) {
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
 * Run an idempotent unit of work through the shared helper. The stored response
 * commits in the same transaction as the effect, serialized per (tenant, key)
 * so concurrent retries cannot duplicate the effect. Replays return the original
 * status and body; reusing a key with different content is rejected.
 */
async function executeIdempotent(
  pool: pg.Pool,
  tenantId: string,
  key: string,
  request: FastifyRequest,
  reply: FastifyReply,
  run: (uow: UnitOfWork) => Promise<IdempotentResult>,
): Promise<FastifyReply> {
  try {
    const outcome = await runIdempotent(pool, tenantId, key, request, run);
    if (outcome.kind === 'mismatch') {
      return reply
        .code(409)
        .send(errorBody('idempotency_key_reuse', request.correlationId, false));
    }
    return reply.code(outcome.statusCode).send(outcome.body);
  } catch (error) {
    return replyForDomainError(error, request, reply);
  }
}

function missingKeyReply(request: FastifyRequest, reply: FastifyReply): FastifyReply {
  return reply
    .code(400)
    .send(errorBody('idempotency_key_required', request.correlationId, false));
}

/**
 * Attribute wiki writes to the authenticated actor. Agent credentials keep
 * agent attribution; user sessions attribute as human (`author_type: 'human'`,
 * audit actor type `user`). The gated dev header keeps the default-agent
 * behavior used by existing local tests.
 */
function wikiActorInput(principal: RequestPrincipal): { readonly actor?: WikiActor } {
  if (principal.authMode === 'credential') {
    return { actor: { type: 'agent', id: principal.actorId } };
  }
  if (principal.authMode === 'user_session') {
    return { actor: { type: 'human', id: principal.actorId } };
  }
  return {};
}

type AuthenticatedWriteResult =
  | { readonly ok: true; readonly principal: RequestPrincipal; readonly key: string }
  | { readonly ok: false };

function readTenantAndKey(request: FastifyRequest, reply: FastifyReply): AuthenticatedWriteResult {
  const principal = requirePrincipal(request);

  const key = readKey(request, reply);
  if (key === undefined) return { ok: false };
  if (key === 'missing') {
    missingKeyReply(request, reply);
    return { ok: false };
  }

  return { ok: true, principal, key };
}

/**
 * Run a read inside one tenant-scoped unit of work. Reads are naturally
 * idempotent, so no key is stored; domain not-found errors become the padded
 * 404 while unexpected failures remain opaque 500s in the server error handler.
 */
async function executeRead(
  pool: pg.Pool,
  request: FastifyRequest,
  reply: FastifyReply,
  run: (uow: UnitOfWork) => Promise<unknown>,
): Promise<FastifyReply> {
  const principal = requirePrincipal(request);

  try {
    const body = await withTenant(pool, principal.tenantId, run);
    return reply.code(200).send(body);
  } catch (error) {
    return replyForDomainError(error, request, reply);
  }
}

export function registerWikiRoutes(app: FastifyInstance, pool: pg.Pool): void {
  attachAuthPool(app, pool);

  registerEndpoint(
    app,
    API_PREFIX,
    ingestSourceEndpoint,
    async (request, reply) => {
      const auth = readTenantAndKey(request, reply);
      if (!auth.ok) return reply;

      const body = request.body as {
        title: string;
        content: string;
        contentType?: string;
        uri?: string;
      };

      return executeIdempotent(pool, auth.principal.tenantId, auth.key, request, reply, async (uow) => {
        const result = await ingestWikiSource(uow, {
          title: body.title,
          content: body.content,
          ...(body.contentType !== undefined ? { contentType: body.contentType } : {}),
          ...(body.uri !== undefined ? { uri: body.uri } : {}),
          ...wikiActorInput(auth.principal),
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
      if (!auth.ok) return reply;

      const { sourceId } = request.params as { sourceId: string };
      const body = request.body as { slug?: string };

      return executeIdempotent(pool, auth.principal.tenantId, auth.key, request, reply, async (uow) => {
        const result = await updateWikiFromSource(uow, {
          sourceId,
          ...(body.slug !== undefined ? { slug: body.slug } : {}),
          ...wikiActorInput(auth.principal),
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
      if (!auth.ok) return reply;

      const body = request.body as { query: string; limit?: number };

      return executeIdempotent(pool, auth.principal.tenantId, auth.key, request, reply, async (uow) => {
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
      if (!auth.ok) return reply;

      const body = request.body as {
        slug: string;
        title: string;
        body: string;
        expectedVersionId?: string;
      };

      return executeIdempotent(pool, auth.principal.tenantId, auth.key, request, reply, async (uow) => {
        const result = await saveDiscovery(uow, {
          slug: body.slug,
          title: body.title,
          body: body.body,
          ...(body.expectedVersionId !== undefined ? { expectedVersionId: body.expectedVersionId } : {}),
          ...wikiActorInput(auth.principal),
        });
        return {
          statusCode: result.created ? 201 : 200,
          body: { page: serializePage(result.page), created: result.created, updated: result.updated },
        };
      });
    },
  );

  registerEndpoint(
    app,
    API_PREFIX,
    listPagesEndpoint,
    async (request, reply) => {
      const { limit } = request.query as { limit?: number };
      return executeRead(pool, request, reply, async (uow) => {
        const pages = await listPages(uow, limit ?? 50);
        return { pages: pages.map(serializePageSummary) };
      });
    },
  );

  registerEndpoint(
    app,
    API_PREFIX,
    readPageEndpoint,
    async (request, reply) => {
      const { slug } = request.params as { slug: string };
      return executeRead(pool, request, reply, async (uow) => {
        const page = await readPage(uow, slug);
        const sources = await sourcesForPage(uow, slug);
        const links = await outboundLinks(uow, page.versionId);
        const incoming = await backlinks(uow, slug);
        return {
          ...serializePage(page),
          sources: sources.map(serializeSource),
          links: links.map(serializeLink),
          backlinks: incoming.map(serializeBacklink),
        };
      });
    },
  );

  registerEndpoint(
    app,
    API_PREFIX,
    pageHistoryEndpoint,
    async (request, reply) => {
      const { slug } = request.params as { slug: string };
      const { limit } = request.query as { limit?: number };
      return executeRead(pool, request, reply, async (uow) => {
        const versions = await pageHistory(uow, slug, limit ?? 50);
        return { versions: versions.map(serializeHistoryEntry) };
      });
    },
  );

  registerEndpoint(
    app,
    API_PREFIX,
    pageReachableEndpoint,
    async (request, reply) => {
      const { slug } = request.params as { slug: string };
      const { depth } = request.query as { depth?: number };
      return executeRead(pool, request, reply, async (uow) => {
        const pages = await traverse(uow, slug, depth ?? 2);
        return { pages: pages.map(serializeReachablePage) };
      });
    },
  );

  registerEndpoint(
    app,
    API_PREFIX,
    readVersionEndpoint,
    async (request, reply) => {
      const { versionId } = request.params as { versionId: string };
      return executeRead(pool, request, reply, async (uow) => {
        const version = await readVersion(uow, versionId);
        return serializePage(version);
      });
    },
  );

  registerEndpoint(
    app,
    API_PREFIX,
    listSourcesEndpoint,
    async (request, reply) => {
      const { limit } = request.query as { limit?: number };
      return executeRead(pool, request, reply, async (uow) => {
        const sources = await listSources(uow, limit ?? 50);
        return { sources: sources.map(serializeSource) };
      });
    },
  );

  registerEndpoint(
    app,
    API_PREFIX,
    readReceiptEndpoint,
    async (request, reply) => {
      const { receiptId } = request.params as { receiptId: string };
      return executeRead(pool, request, reply, async (uow) => {
        const receipt = await readReceipt(uow, receiptId);
        return serializeReceipt(receipt);
      });
    },
  );
}
