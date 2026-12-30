/**
 * The wiki loop: ingest → update → cited query → save discovery.
 *
 * This package owns no tables and no entities. It stands between the domain
 * modules and a surface (MCP today, HTTP next), so the loop has one
 * implementation rather than one per surface:
 *
 *   - sources are stored by @wikern/ingestion (immutable raw originals)
 *   - drafts come from the @wikern/agent-platform synthesis seam
 *   - pages are written by @wikern/knowledge (append-only versions)
 *   - search and receipts belong to @wikern/retrieval
 *
 * Everything below runs inside the caller's {@link UnitOfWork}, so each
 * operation is one transaction with one tenant context. A surface must not
 * open separate transactions per step and call that the same loop.
 */

import { audit, type UnitOfWork } from '@wikern/shared';
import {
  extractiveSynthesizer,
  slugify,
  type WikiSynthesizer,
} from '@wikern/agent-platform';
import {
  ingestSource,
  linkSourceToVersion,
  readSource,
  sourceAppliedToPage,
  type IngestSourceInput,
  type IngestSourceResult,
  type Source,
} from '@wikern/ingestion';
import {
  PageNotFoundError,
  addLink,
  createPage,
  editPage,
  InvalidPageError,
  readPage,
  readVersion,
  type PageVersion,
} from '@wikern/knowledge';
import {
  recordReceipt,
  search,
  type Embedder,
  type SearchMode,
} from '@wikern/retrieval';

/** Stable default agent author id (UUIDv7-shaped, valid for page_version.author_id). */
export const DEFAULT_AGENT_ID = '00000000-0000-7000-8000-000000000001';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const DEFAULT_QUERY_LIMIT = 5;
const MAX_QUERY_LIMIT = 20;

export class InvalidWikiInputError extends Error {
  readonly code = 'invalid_wiki_input' as const;

  constructor(message: string) {
    super(message);
    this.name = 'InvalidWikiInputError';
  }
}

export interface IngestWikiSourceResult extends IngestSourceResult {
  readonly source: Source;
}

/** Who a wiki write is attributed to. Surfaces pass user actors for human sessions. */
export interface WikiActor {
  readonly type: 'agent' | 'human';
  readonly id: string;
}

export interface WikiActorInput {
  /** Preferred explicit actor. When absent, existing `agentId`/default-agent behavior applies. */
  readonly actor?: WikiActor;
  /** Backward-compatible agent actor id. Ignored when `actor` is provided. */
  readonly agentId?: string;
}

function assertAgentId(agentId: string | undefined): string {
  const id = agentId ?? DEFAULT_AGENT_ID;
  if (!UUID_RE.test(id)) {
    throw new InvalidWikiInputError('agentId must be a well-formed UUID');
  }
  return id;
}

function resolveActor(input: WikiActorInput): WikiActor {
  if (input.actor !== undefined) {
    if (input.actor.type !== 'agent' && input.actor.type !== 'human') {
      throw new InvalidWikiInputError('actor.type must be "agent" or "human"');
    }
    if (typeof input.actor.id !== 'string' || !UUID_RE.test(input.actor.id)) {
      throw new InvalidWikiInputError('actor.id must be a well-formed UUID');
    }
    return { type: input.actor.type, id: input.actor.id };
  }
  return { type: 'agent', id: assertAgentId(input.agentId) };
}

function auditActor(actor: WikiActor): { actorType: 'agent' | 'user'; actorId: string } {
  return { actorType: actor.type === 'human' ? 'user' : 'agent', actorId: actor.id };
}

function assertSlug(slug: string): void {
  if (!SLUG_RE.test(slug)) {
    throw new InvalidWikiInputError(
      `invalid slug ${JSON.stringify(slug)}: lowercase letters, digits, hyphens and underscores only`,
    );
  }
}

/**
 * Store a raw source, attributing the audit entry to the acting actor.
 * Thin alias over @wikern/ingestion so surfaces have one entry point.
 */
export async function ingestWikiSource(
  uow: UnitOfWork,
  input: Omit<IngestSourceInput, 'actor'> & WikiActorInput,
): Promise<IngestWikiSourceResult> {
  const actor = resolveActor(input);
  const { agentId: _agentId, actor: _actor, ...sourceInput } = input;
  return ingestSource(uow, {
    ...sourceInput,
    actor: { type: actor.type, id: actor.id },
  });
}

export interface UpdateWikiInput extends WikiActorInput {
  readonly sourceId: string;
  /** Target page slug. Defaults to a slug derived from the source title. */
  readonly slug?: string;
  readonly synthesizer?: WikiSynthesizer;
}

export interface PlaceLink {
  readonly toSlug: string;
  readonly relation: string;
}

export interface UpdateWikiResult {
  readonly source: Source;
  readonly page: PageVersion;
  /** True when this call created the page. */
  readonly created: boolean;
  /** True when this call appended a new page version. */
  readonly updated: boolean;
  /** True when the source was already linked to this page, so nothing changed. */
  readonly alreadyApplied: boolean;
  readonly synthesizer: string;
  readonly links: readonly PlaceLink[];
  readonly unresolvedLinks: readonly string[];
}

/**
 * Apply a stored source to the wiki.
 *
 * Idempotent per (source, page): if provenance already records this source on
 * the page, the current page is returned unchanged. Otherwise the synthesizer
 * produces a draft, the draft is written as a new immutable page version
 * (optimistic concurrency against the existing version), and the source is
 * linked to that version in the same transaction.
 */
export async function updateWikiFromSource(
  uow: UnitOfWork,
  input: UpdateWikiInput,
): Promise<UpdateWikiResult> {
  const actor = resolveActor(input);
  if (input.slug !== undefined) assertSlug(input.slug);

  const source = await readSource(uow, input.sourceId);
  const requestedSlug = input.slug ?? slugify(source.title);

  if (await sourceAppliedToPage(uow, source.id, requestedSlug)) {
    const page = await readPage(uow, requestedSlug);
    return {
      source,
      page,
      created: false,
      updated: false,
      alreadyApplied: true,
      synthesizer: (input.synthesizer ?? extractiveSynthesizer).name,
      links: [],
      unresolvedLinks: [],
    };
  }

  let existing: PageVersion | null = null;
  try {
    existing = await readPage(uow, requestedSlug);
  } catch (error) {
    if (!(error instanceof PageNotFoundError)) throw error;
  }

  const synthesizer = input.synthesizer ?? extractiveSynthesizer;
  const draft = await synthesizer.synthesize({
    source: {
      id: source.id,
      title: source.title,
      content: source.content,
      contentType: source.contentType,
      uri: source.uri,
    },
    existingPage:
      existing === null
        ? null
        : {
            slug: requestedSlug,
            title: existing.title,
            body: existing.body,
            versionId: existing.versionId,
          },
  });

  const finalSlug = existing === null ? requestedSlug : existing.slug;
  const author = { type: actor.type, id: actor.id };
  const auditAttribution = auditActor(actor);

  let page: PageVersion;
  let created = false;
  let updated = false;

  if (existing === null) {
    page = await createPage(uow, {
      slug: finalSlug,
      title: draft.title,
      body: draft.body,
      author,
    });
    created = true;
    updated = true;
    await audit(uow, {
      ...auditAttribution,
      action: 'page.created',
      resourceType: 'page',
      resourceId: page.pageId,
      resourceVersion: page.versionNumber,
      afterHash: page.contentDigest,
      changedFields: ['title', 'body'],
    });
  } else {
    page = await editPage(uow, {
      slug: existing.slug,
      title: draft.title,
      body: draft.body,
      author,
      expectedVersionId: existing.versionId,
    });
    updated = page.versionId !== existing.versionId;
    if (updated) {
      await audit(uow, {
        ...auditAttribution,
        action: 'page.updated',
        resourceType: 'page',
        resourceId: page.pageId,
        resourceVersion: page.versionNumber,
        beforeHash: existing.contentDigest,
        afterHash: page.contentDigest,
        changedFields: ['title', 'body'],
      });
    }
  }

  await linkSourceToVersion(uow, { sourceId: source.id, versionId: page.versionId });

  const links: PlaceLink[] = [];
  const unresolvedLinks: string[] = [];
  for (const link of draft.links) {
    if (link.toSlug === page.slug) continue;
    try {
      await addLink(uow, {
        fromVersionId: page.versionId,
        toSlug: link.toSlug,
        relation: link.relation,
      });
      links.push({ toSlug: link.toSlug, relation: link.relation });
    } catch (error) {
      if (error instanceof PageNotFoundError) {
        unresolvedLinks.push(link.toSlug);
        continue;
      }
      if (error instanceof InvalidPageError) continue;
      throw error;
    }
  }

  return {
    source,
    page,
    created,
    updated,
    alreadyApplied: false,
    synthesizer: synthesizer.name,
    links,
    unresolvedLinks,
  };
}

export interface QueryWikiInput {
  readonly query: string;
  readonly limit?: number;
  readonly embedder?: Embedder;
  /** Defaults to true. False skips persisting a receipt (e.g. previews). */
  readonly recordReceipt?: boolean;
}

export interface Citation {
  /** 1-based marker: `[1]` in a synthesized answer refers to this entry. */
  readonly index: number;
  readonly pageId: string;
  readonly slug: string;
  readonly title: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly score: number;
  readonly snippet: string | null;
  readonly lexicalRank: number | null;
  readonly semanticRank: number | null;
  /** Full content of the matched version, read by id so it is exactly what was ranked. */
  readonly body: string;
}

export interface QueryWikiResult {
  readonly query: string;
  readonly mode: SearchMode;
  readonly degradedReason: string | null;
  readonly citations: readonly Citation[];
  readonly receiptId: string | null;
}

/**
 * Query the wiki and return evidence with stable citations.
 *
 * The answer shape is deliberately evidence-first: each citation names the exact
 * page version it came from, and the receipt records the same ordered version
 * set. An LLM caller can cite `[n]`; a later verification can read the receipt's
 * version ids and recover the exact content that was ranked.
 */
export async function queryWiki(
  uow: UnitOfWork,
  input: QueryWikiInput,
): Promise<QueryWikiResult> {
  const requested = input.limit ?? DEFAULT_QUERY_LIMIT;
  const limit = Math.min(Math.max(1, Math.trunc(requested)), MAX_QUERY_LIMIT);
  const query = input.query.trim();

  const searchResult =
    input.embedder === undefined
      ? await search(uow, query, { limit })
      : await search(uow, query, { limit, embedder: input.embedder });

  const citations: Citation[] = [];
  for (let i = 0; i < searchResult.hits.length; i += 1) {
    const hit = searchResult.hits[i]!;
    const version = await readVersion(uow, hit.versionId);
    citations.push({
      index: i + 1,
      pageId: hit.pageId,
      slug: hit.slug,
      title: hit.title,
      versionId: hit.versionId,
      versionNumber: hit.versionNumber,
      score: hit.score,
      snippet: hit.snippet,
      lexicalRank: hit.lexicalRank,
      semanticRank: hit.semanticRank,
      body: version.body,
    });
  }

  let receiptId: string | null = null;
  if (input.recordReceipt !== false) {
    const receipt = await recordReceipt(uow, { query, result: searchResult });
    receiptId = receipt.id;
  }

  return {
    query,
    mode: searchResult.mode,
    degradedReason: searchResult.degradedReason ?? null,
    citations,
    receiptId,
  };
}

export interface SaveDiscoveryInput extends WikiActorInput {
  readonly slug: string;
  readonly title: string;
  readonly body: string;
  /** Required when the slug already exists; pass the versionId that was read. */
  readonly expectedVersionId?: string;
}

export interface SaveDiscoveryResult {
  readonly page: PageVersion;
  readonly created: boolean;
  readonly updated: boolean;
}

/**
 * Save a useful discovery back into the wiki as a versioned page.
 *
 * Creates when the slug is new. When the slug exists, an `expectedVersionId`
 * is required: silently overwriting a page an agent has not read is how a
 * discovery erases an earlier source.
 */
export async function saveDiscovery(
  uow: UnitOfWork,
  input: SaveDiscoveryInput,
): Promise<SaveDiscoveryResult> {
  const actor = resolveActor(input);
  assertSlug(input.slug);
  const author = { type: actor.type, id: actor.id };
  const auditAttribution = auditActor(actor);

  let existing: PageVersion | null = null;
  try {
    existing = await readPage(uow, input.slug);
  } catch (error) {
    if (!(error instanceof PageNotFoundError)) throw error;
  }

  if (existing === null) {
    if (input.expectedVersionId !== undefined) {
      throw new InvalidWikiInputError(
        'expectedVersionId was supplied but the page does not exist; omit it to create the page',
      );
    }
    const page = await createPage(uow, {
      slug: input.slug,
      title: input.title,
      body: input.body,
      author,
    });
    await audit(uow, {
      ...auditAttribution,
      action: 'page.created',
      resourceType: 'page',
      resourceId: page.pageId,
      resourceVersion: page.versionNumber,
      afterHash: page.contentDigest,
      changedFields: ['title', 'body'],
    });
    return { page, created: true, updated: true };
  }

  if (input.expectedVersionId === undefined) {
    throw new InvalidWikiInputError(
      `page ${JSON.stringify(input.slug)} already exists; read it and pass expectedVersionId to update it`,
    );
  }

  const page = await editPage(uow, {
    slug: input.slug,
    title: input.title,
    body: input.body,
    author,
    expectedVersionId: input.expectedVersionId,
  });
  const updated = page.versionId !== existing.versionId;
  if (updated) {
    await audit(uow, {
      ...auditAttribution,
      action: 'page.updated',
      resourceType: 'page',
      resourceId: page.pageId,
      resourceVersion: page.versionNumber,
      beforeHash: existing.contentDigest,
      afterHash: page.contentDigest,
      changedFields: ['title', 'body'],
    });
  }
  return { page, created: false, updated };
}
