/**
 * Preserved source documents — the evidence a wiki page is derived from.
 *
 * A source is stored by value, not by reference, because the whole point of the
 * wiki is that a claim can be traced to the original material that supported it.
 * If the original lives only at a URL, it can change or disappear and the
 * provenance becomes a dead pointer. The raw document is therefore stored once
 * and never updated (migration 0012 enforces immutability).
 *
 * Re-ingesting identical material is idempotent per tenant via the content
 * digest: a retried tool call converges on the existing source rather than
 * creating a second provenance root.
 */

import { createHash } from 'node:crypto';
import { audit, newId, SYSTEM_ACTOR_ID, type UnitOfWork } from '@wikern/shared';

export type SourceActorType = 'human' | 'agent' | 'system' | 'service';

export interface SourceActor {
  readonly type: SourceActorType;
  readonly id: string;
}

export interface Source {
  readonly id: string;
  readonly tenantId: string;
  readonly title: string;
  readonly content: string;
  readonly contentType: string;
  readonly uri: string | null;
  readonly contentDigest: string;
  readonly createdAt: Date;
}

/** A list view without the content body, for callers that only need identity. */
export interface SourceSummary {
  readonly id: string;
  readonly title: string;
  readonly contentType: string;
  readonly uri: string | null;
  readonly contentDigest: string;
  readonly createdAt: Date;
}

export interface IngestSourceInput {
  readonly title: string;
  readonly content: string;
  readonly contentType?: string;
  readonly uri?: string | null;
  readonly actor?: SourceActor;
}

export interface IngestSourceResult {
  readonly source: Source;
  /** False when identical material already existed for this tenant. */
  readonly created: boolean;
}

export interface SourcePageLink {
  readonly id: string;
  readonly sourceId: string;
  readonly versionId: string;
  readonly relation: string;
  readonly createdAt: Date;
}

export class InvalidSourceError extends Error {
  readonly code = 'invalid_source' as const;

  constructor(message: string) {
    super(message);
    this.name = 'InvalidSourceError';
  }
}

export class SourceNotFoundError extends Error {
  readonly code = 'source_not_found' as const;
  readonly ref: string;

  constructor(ref: string) {
    super(`source not found: ${ref}`);
    this.name = 'SourceNotFoundError';
    this.ref = ref;
  }
}

export const MAX_TITLE_LENGTH = 500;
export const MAX_CONTENT_LENGTH = 1_000_000;
export const MAX_URI_LENGTH = 2048;
export const DEFAULT_CONTENT_TYPE = 'text/markdown';

const CONTENT_TYPE_RE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/;
const RELATION_RE = /^[a-z0-9][a-z0-9_-]*$/;
const MAX_RELATION_LENGTH = 100;
export const DEFAULT_RELATION = 'derived-from';

function digestOf(title: string, contentType: string, content: string): string {
  return createHash('sha256').update(`${contentType}\0${title}\0${content}`, 'utf8').digest('hex');
}

interface SourceRow {
  id: string;
  tenant_id: string;
  title: string;
  content: string;
  content_type: string;
  uri: string | null;
  content_digest: string;
  created_at: Date;
}

function toSource(row: SourceRow): Source {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    title: row.title,
    content: row.content,
    contentType: row.content_type,
    uri: row.uri,
    contentDigest: row.content_digest,
    createdAt: row.created_at,
  };
}

const SOURCE_COLUMNS = `
  id, tenant_id, title, content, content_type, uri, content_digest, created_at
`;

const INSERT_SOURCE_SQL = `
  INSERT INTO source (id, tenant_id, title, content, content_type, uri, content_digest)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
  ON CONFLICT (tenant_id, content_digest) DO NOTHING
  RETURNING ${SOURCE_COLUMNS};
`;

const SELECT_SOURCE_BY_DIGEST_SQL = `
  SELECT ${SOURCE_COLUMNS}
  FROM source
  WHERE content_digest = $1;
`;

const SELECT_SOURCE_SQL = `
  SELECT ${SOURCE_COLUMNS}
  FROM source
  WHERE id = $1;
`;

const LIST_SOURCES_SQL = `
  SELECT id, title, content_type, uri, content_digest, created_at
  FROM source
  ORDER BY created_at DESC, id DESC
  LIMIT $1;
`;

/**
 * Store a raw source document.
 *
 * @throws {InvalidSourceError} for empty/oversized content, a malformed content
 * type, or an over-long URI.
 */
export async function ingestSource(
  uow: UnitOfWork,
  input: IngestSourceInput,
): Promise<IngestSourceResult> {
  const title = input.title.trim();
  if (title === '') throw new InvalidSourceError('title must not be empty');
  if (title.length > MAX_TITLE_LENGTH) {
    throw new InvalidSourceError(`title exceeds ${MAX_TITLE_LENGTH} characters`);
  }
  if (input.content.trim() === '') throw new InvalidSourceError('content must not be empty');
  if (input.content.length > MAX_CONTENT_LENGTH) {
    throw new InvalidSourceError(`content exceeds ${MAX_CONTENT_LENGTH} characters`);
  }

  const contentType = (input.contentType ?? DEFAULT_CONTENT_TYPE).trim().toLowerCase();
  if (!CONTENT_TYPE_RE.test(contentType)) {
    throw new InvalidSourceError(`invalid content type ${JSON.stringify(input.contentType)}`);
  }

  const uri = input.uri ?? null;
  if (uri !== null && (uri.length === 0 || uri.length > MAX_URI_LENGTH)) {
    throw new InvalidSourceError(`uri must be non-empty and at most ${MAX_URI_LENGTH} characters`);
  }

  const digest = digestOf(title, contentType, input.content);
  const id = newId();

  const inserted = (await uow.client.query(INSERT_SOURCE_SQL, [
    id,
    uow.tenantId,
    title,
    input.content,
    contentType,
    uri,
    digest,
  ])) as { rows: SourceRow[] };

  const insertedRow = inserted.rows[0];
  if (insertedRow === undefined) {
    // Conflict: identical material already exists in this tenant. Return it so a
    // retried ingest converges.
    const existing = (await uow.client.query(SELECT_SOURCE_BY_DIGEST_SQL, [digest])) as {
      rows: SourceRow[];
    };
    const row = existing.rows[0];
    if (row === undefined) {
      throw new InvalidSourceError('source could not be stored or read back');
    }
    return { source: toSource(row), created: false };
  }

  const source = toSource(insertedRow);
  const actor = input.actor ?? { type: 'system', id: SYSTEM_ACTOR_ID };
  await audit(uow, {
    actorType: actor.type === 'human' ? 'user' : actor.type,
    actorId: actor.id,
    action: 'source.ingested',
    resourceType: 'source',
    resourceId: source.id,
    afterHash: source.contentDigest,
    changedFields: ['title', 'content', 'content_type'],
  });

  return { source, created: true };
}

/** Read a source by id, including its preserved content. */
export async function readSource(uow: UnitOfWork, sourceId: string): Promise<Source> {
  const result = (await uow.client.query(SELECT_SOURCE_SQL, [sourceId])) as { rows: SourceRow[] };
  const row = result.rows[0];
  if (row === undefined) throw new SourceNotFoundError(sourceId);
  return toSource(row);
}

/** Newest sources first. Bodies are omitted — use {@link readSource} for those. */
export async function listSources(uow: UnitOfWork, limit = 50): Promise<SourceSummary[]> {
  const capped = Math.min(Math.max(1, Math.trunc(limit)), 500);
  const result = (await uow.client.query(LIST_SOURCES_SQL, [capped])) as {
    rows: Array<{
      id: string;
      title: string;
      content_type: string;
      uri: string | null;
      content_digest: string;
      created_at: Date;
    }>;
  };
  return result.rows.map((r) => ({
    id: r.id,
    title: r.title,
    contentType: r.content_type,
    uri: r.uri,
    contentDigest: r.content_digest,
    createdAt: r.created_at,
  }));
}

const INSERT_SOURCE_PAGE_SQL = `
  INSERT INTO source_page (id, tenant_id, source_id, version_id, relation)
  VALUES ($1, $2, $3, $4, $5)
  ON CONFLICT (source_id, version_id, relation) DO NOTHING
  RETURNING id, source_id, version_id, relation, created_at;
`;

const SELECT_SOURCE_PAGE_SQL = `
  SELECT id, source_id, version_id, relation, created_at
  FROM source_page
  WHERE source_id = $1 AND version_id = $2 AND relation = $3;
`;

const VERSION_EXISTS_SQL = `SELECT page_id FROM page_version WHERE id = $1;`;

/**
 * Record that a page version was derived from a source.
 *
 * The version must exist and the source must exist — both are enforced by
 * foreign keys, but they are checked first so a missing endpoint produces the
 * domain error rather than an opaque constraint violation.
 */
export async function linkSourceToVersion(
  uow: UnitOfWork,
  input: { sourceId: string; versionId: string; relation?: string },
): Promise<SourcePageLink> {
  const relation = input.relation ?? DEFAULT_RELATION;
  if (!RELATION_RE.test(relation) || relation.length > MAX_RELATION_LENGTH) {
    throw new InvalidSourceError(
      `invalid relation ${JSON.stringify(relation)}: lowercase letters, digits, hyphens and underscores only`,
    );
  }

  const source = (await uow.client.query(SELECT_SOURCE_SQL, [input.sourceId])) as {
    rows: SourceRow[];
  };
  if (source.rows[0] === undefined) throw new SourceNotFoundError(input.sourceId);

  const version = (await uow.client.query(VERSION_EXISTS_SQL, [input.versionId])) as {
    rows: Array<{ page_id: string }>;
  };
  if (version.rows[0] === undefined) {
    throw new InvalidSourceError(`page version not found: ${input.versionId}`);
  }

  const inserted = (await uow.client.query(INSERT_SOURCE_PAGE_SQL, [
    newId(),
    uow.tenantId,
    input.sourceId,
    input.versionId,
    relation,
  ])) as {
    rows: Array<{
      id: string;
      source_id: string;
      version_id: string;
      relation: string;
      created_at: Date;
    }>;
  };

  if (inserted.rows[0] !== undefined) {
    const r = inserted.rows[0];
    return {
      id: r.id,
      sourceId: r.source_id,
      versionId: r.version_id,
      relation: r.relation,
      createdAt: r.created_at,
    };
  }

  const existing = (await uow.client.query(SELECT_SOURCE_PAGE_SQL, [
    input.sourceId,
    input.versionId,
    relation,
  ])) as {
    rows: Array<{
      id: string;
      source_id: string;
      version_id: string;
      relation: string;
      created_at: Date;
    }>;
  };
  const r = existing.rows[0];
  if (r === undefined) throw new InvalidSourceError('source-page link could not be stored or read back');
  return {
    id: r.id,
    sourceId: r.source_id,
    versionId: r.version_id,
    relation: r.relation,
    createdAt: r.created_at,
  };
}

const SOURCE_APPLIED_TO_PAGE_SQL = `
  SELECT 1 AS applied
  FROM source_page sp
  JOIN page_version v ON v.id = sp.version_id
  JOIN page p ON p.id = v.page_id
  WHERE sp.source_id = $1 AND p.slug = $2
  LIMIT 1;
`;

/**
 * True when this source has already been applied to any version of the page.
 * Used to keep re-running the synthesis step idempotent.
 */
export async function sourceAppliedToPage(
  uow: UnitOfWork,
  sourceId: string,
  slug: string,
): Promise<boolean> {
  const result = (await uow.client.query(SOURCE_APPLIED_TO_PAGE_SQL, [sourceId, slug])) as {
    rows: Array<{ applied: number }>;
  };
  return result.rows.length > 0;
}

const SOURCES_FOR_PAGE_SQL = `
  SELECT DISTINCT s.id, s.title, s.content_type, s.uri, s.content_digest, s.created_at
  FROM source_page sp
  JOIN source s ON s.id = sp.source_id
  JOIN page_version v ON v.id = sp.version_id
  JOIN page p ON p.id = v.page_id
  WHERE p.slug = $1
  ORDER BY s.created_at, s.id;
`;

/** All sources that have contributed to any version of a page. */
export async function sourcesForPage(uow: UnitOfWork, slug: string): Promise<SourceSummary[]> {
  const result = (await uow.client.query(SOURCES_FOR_PAGE_SQL, [slug])) as {
    rows: Array<{
      id: string;
      title: string;
      content_type: string;
      uri: string | null;
      content_digest: string;
      created_at: Date;
    }>;
  };
  return result.rows.map((r) => ({
    id: r.id,
    title: r.title,
    contentType: r.content_type,
    uri: r.uri,
    contentDigest: r.content_digest,
    createdAt: r.created_at,
  }));
}
