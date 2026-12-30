/**
 * Page reads and writes.
 *
 * Every function here takes a {@link UnitOfWork}, which is proof that the caller
 * opened a transaction and set a tenant context. That is why none of this code
 * mentions tenant_id in a WHERE clause: the RLS policy from migration 0010
 * applies it, and duplicating it here would create a second place for the
 * isolation rule to be wrong.
 *
 * Writes are append-only. `editPage` inserts a new version and repoints
 * page_current; it never updates a version, which the database would reject
 * anyway (see the immutability trigger in 0010).
 */

import { hashContent } from '@wikern/audit';
import { newId, type UnitOfWork } from '@wikern/shared';
import { InvalidPageError, PageNotFoundError, SlugConflictError, StaleEditError } from './errors.ts';

/** Who wrote a version. Agents are first-class authors, not a special case. */
export type AuthorType = 'human' | 'agent' | 'system';

export interface Author {
  readonly type: AuthorType;
  readonly id: string;
}

/** A page's identity plus the content of one specific version. */
export interface PageVersion {
  readonly pageId: string;
  readonly slug: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly title: string;
  readonly body: string;
  readonly contentDigest: string;
  readonly parentVersionId: string | null;
  readonly authorType: AuthorType;
  readonly authorId: string;
  readonly createdAt: Date;
}

/** One entry in a page's history. Excludes the body, which is the expensive part. */
export interface HistoryEntry {
  readonly versionId: string;
  readonly versionNumber: number;
  readonly title: string;
  readonly contentDigest: string;
  readonly authorType: AuthorType;
  readonly authorId: string;
  readonly createdAt: Date;
}

/**
 * Postgres error code for a unique-constraint violation.
 * Used to turn a race into a domain error rather than a 500 — see createPage.
 */
const UNIQUE_VIOLATION = '23505';

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const MAX_SLUG_LENGTH = 200;
const MAX_TITLE_LENGTH = 500;

/**
 * Content digest over the fields that constitute "the content".
 *
 * Reuses the audit package's canonicalising hash rather than hashing a
 * concatenation, so the digest is stable against field reordering and is computed
 * exactly the same way as every other digest in the system. Title is included
 * because renaming a page is a content change — a reader who saw the old title
 * saw different content.
 */
function digestOf(title: string, body: string): string {
  return hashContent({ title, body });
}

function assertValidSlug(slug: string): void {
  if (!SLUG_RE.test(slug)) {
    throw new InvalidPageError(
      `invalid slug ${JSON.stringify(slug)}: must start with a letter or digit and contain ` +
        'only lowercase letters, digits, hyphens and underscores',
    );
  }
  if (slug.length > MAX_SLUG_LENGTH) {
    throw new InvalidPageError(`slug exceeds ${MAX_SLUG_LENGTH} characters`);
  }
}

function assertValidTitle(title: string): void {
  if (title.trim() === '') {
    throw new InvalidPageError('title must not be empty');
  }
  if (title.length > MAX_TITLE_LENGTH) {
    throw new InvalidPageError(`title exceeds ${MAX_TITLE_LENGTH} characters`);
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === UNIQUE_VIOLATION;
}

interface VersionRow {
  page_id: string;
  slug: string;
  version_id: string;
  version_number: number;
  title: string;
  body: string;
  content_digest: string;
  parent_version_id: string | null;
  author_type: AuthorType;
  author_id: string;
  created_at: Date;
}

function toPageVersion(row: VersionRow): PageVersion {
  return {
    pageId: row.page_id,
    slug: row.slug,
    versionId: row.version_id,
    versionNumber: row.version_number,
    title: row.title,
    body: row.body,
    contentDigest: row.content_digest,
    parentVersionId: row.parent_version_id,
    authorType: row.author_type,
    authorId: row.author_id,
    createdAt: row.created_at,
  };
}

const INSERT_PAGE_SQL = `
  INSERT INTO page (id, tenant_id, slug)
  VALUES ($1, $2, $3);
`;

const INSERT_VERSION_SQL = `
  INSERT INTO page_version (
    id, tenant_id, page_id, version_number, title, body,
    content_digest, parent_version_id, author_type, author_id
  )
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10);
`;

const UPSERT_CURRENT_SQL = `
  INSERT INTO page_current (tenant_id, page_id, version_id)
  VALUES ($1, $2, $3)
  ON CONFLICT (page_id) DO UPDATE
    SET version_id = EXCLUDED.version_id,
        updated_at = now();
`;

const TOUCH_PAGE_SQL = `UPDATE page SET updated_at = now() WHERE id = $1;`;

/**
 * Create a page with its first version.
 *
 * @throws {SlugConflictError} if the slug is taken in this tenant.
 * @throws {InvalidPageError} if slug or title are malformed.
 */
export async function createPage(
  uow: UnitOfWork,
  input: { slug: string; title: string; body: string; author: Author },
): Promise<PageVersion> {
  assertValidSlug(input.slug);
  assertValidTitle(input.title);

  const pageId = newId();
  const versionId = newId();
  const digest = digestOf(input.title, input.body);

  try {
    await uow.client.query(INSERT_PAGE_SQL, [pageId, uow.tenantId, input.slug]);
  } catch (error) {
    // Checking the constraint violation rather than pre-querying for the slug:
    // a SELECT-then-INSERT is a race, and under concurrent creation the loser
    // would get an opaque 500 instead of the conflict that actually happened.
    if (isUniqueViolation(error)) throw new SlugConflictError(input.slug);
    throw error;
  }

  await uow.client.query(INSERT_VERSION_SQL, [
    versionId,
    uow.tenantId,
    pageId,
    1,
    input.title,
    input.body,
    digest,
    null,
    input.author.type,
    input.author.id,
  ]);

  await uow.client.query(UPSERT_CURRENT_SQL, [uow.tenantId, pageId, versionId]);

  return {
    pageId,
    slug: input.slug,
    versionId,
    versionNumber: 1,
    title: input.title,
    body: input.body,
    contentDigest: digest,
    parentVersionId: null,
    authorType: input.author.type,
    authorId: input.author.id,
    createdAt: new Date(),
  };
}

const READ_CURRENT_BY_SLUG_SQL = `
  SELECT p.id            AS page_id,
         p.slug          AS slug,
         v.id            AS version_id,
         v.version_number,
         v.title,
         v.body,
         v.content_digest,
         v.parent_version_id,
         v.author_type,
         v.author_id,
         v.created_at
  FROM page p
  JOIN page_current c ON c.page_id = p.id
  JOIN page_version v ON v.id = c.version_id
  WHERE p.slug = $1;
`;

/**
 * Read the current version of a page by slug.
 *
 * @throws {PageNotFoundError} if no such page exists in this tenant.
 */
export async function readPage(uow: UnitOfWork, slug: string): Promise<PageVersion> {
  const result = (await uow.client.query(READ_CURRENT_BY_SLUG_SQL, [slug])) as { rows: VersionRow[] };
  const row = result.rows[0];
  if (row === undefined) throw new PageNotFoundError(slug);
  return toPageVersion(row);
}

export interface PageSummary {
  readonly pageId: string;
  readonly slug: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly title: string;
  readonly updatedAt: Date;
}

const LIST_PAGES_SQL = `
  SELECT p.id            AS page_id,
         p.slug          AS slug,
         v.id            AS version_id,
         v.version_number,
         v.title,
         c.updated_at
  FROM page p
  JOIN page_current c ON c.page_id = p.id
  JOIN page_version v ON v.id = c.version_id
  ORDER BY c.updated_at DESC, p.slug
  LIMIT $1;
`;

/** Current pages, most recently updated first. Bodies are omitted. */
export async function listPages(uow: UnitOfWork, limit = 50): Promise<PageSummary[]> {
  const capped = Math.min(Math.max(1, Math.trunc(limit)), 500);
  const result = (await uow.client.query(LIST_PAGES_SQL, [capped])) as {
    rows: Array<{
      page_id: string;
      slug: string;
      version_id: string;
      version_number: number;
      title: string;
      updated_at: Date;
    }>;
  };
  return result.rows.map((r) => ({
    pageId: r.page_id,
    slug: r.slug,
    versionId: r.version_id,
    versionNumber: r.version_number,
    title: r.title,
    updatedAt: r.updated_at,
  }));
}

const READ_VERSION_SQL = `
  SELECT p.id            AS page_id,
         p.slug          AS slug,
         v.id            AS version_id,
         v.version_number,
         v.title,
         v.body,
         v.content_digest,
         v.parent_version_id,
         v.author_type,
         v.author_id,
         v.created_at
  FROM page_version v
  JOIN page p ON p.id = v.page_id
  WHERE v.id = $1;
`;

/**
 * Read one specific version by its id, current or not.
 *
 * This is the function that makes a retrieval receipt meaningful: given a receipt
 * naming version ids, this reconstructs exactly the content an agent was shown,
 * however many edits have landed since.
 *
 * @throws {PageNotFoundError} if no such version exists in this tenant.
 */
export async function readVersion(uow: UnitOfWork, versionId: string): Promise<PageVersion> {
  const result = (await uow.client.query(READ_VERSION_SQL, [versionId])) as { rows: VersionRow[] };
  const row = result.rows[0];
  if (row === undefined) throw new PageNotFoundError(versionId);
  return toPageVersion(row);
}

const CURRENT_STATE_SQL = `
  SELECT p.id                AS page_id,
         c.version_id        AS current_version_id,
         v.version_number    AS current_version_number
  FROM page p
  JOIN page_current c ON c.page_id = p.id
  JOIN page_version v ON v.id = c.version_id
  WHERE p.slug = $1
  FOR UPDATE OF p;
`;

/**
 * Append a new version to a page.
 *
 * `expectedVersionId` is the optimistic-concurrency token: pass the versionId the
 * edit was based on. Omit it only for blind overwrites, which agents should not do.
 *
 * Returns the existing current version unchanged when the content is identical —
 * an agent re-proposing the same text should not inflate the history, and a
 * no-change version would make "what actually changed here" harder to answer for
 * every future reader.
 *
 * @throws {PageNotFoundError} if the page does not exist in this tenant.
 * @throws {StaleEditError} if the page moved since `expectedVersionId` was read.
 */
export async function editPage(
  uow: UnitOfWork,
  input: {
    slug: string;
    title: string;
    body: string;
    author: Author;
    expectedVersionId?: string;
  },
): Promise<PageVersion> {
  assertValidTitle(input.title);

  // FOR UPDATE on the page row serialises concurrent edits to the same page.
  // Without it, two transactions could both read version 3 and both insert
  // version 4 — one would lose to the unique constraint with an opaque error
  // instead of the StaleEditError the caller can actually act on.
  const state = (await uow.client.query(CURRENT_STATE_SQL, [input.slug])) as {
    rows: Array<{ page_id: string; current_version_id: string; current_version_number: number }>;
  };
  const current = state.rows[0];
  if (current === undefined) throw new PageNotFoundError(input.slug);

  if (input.expectedVersionId !== undefined && input.expectedVersionId !== current.current_version_id) {
    throw new StaleEditError(input.expectedVersionId, current.current_version_id);
  }

  const digest = digestOf(input.title, input.body);
  const existing = (await uow.client.query(
    `SELECT content_digest FROM page_version WHERE id = $1;`,
    [current.current_version_id],
  )) as { rows: Array<{ content_digest: string }> };

  if (existing.rows[0]?.content_digest === digest) {
    return readVersion(uow, current.current_version_id);
  }

  const versionId = newId();
  const versionNumber = current.current_version_number + 1;

  await uow.client.query(INSERT_VERSION_SQL, [
    versionId,
    uow.tenantId,
    current.page_id,
    versionNumber,
    input.title,
    input.body,
    digest,
    current.current_version_id,
    input.author.type,
    input.author.id,
  ]);

  await uow.client.query(UPSERT_CURRENT_SQL, [uow.tenantId, current.page_id, versionId]);
  await uow.client.query(TOUCH_PAGE_SQL, [current.page_id]);

  return {
    pageId: current.page_id,
    slug: input.slug,
    versionId,
    versionNumber,
    title: input.title,
    body: input.body,
    contentDigest: digest,
    parentVersionId: current.current_version_id,
    authorType: input.author.type,
    authorId: input.author.id,
    createdAt: new Date(),
  };
}

const HISTORY_SQL = `
  SELECT v.id AS version_id,
         v.version_number,
         v.title,
         v.content_digest,
         v.author_type,
         v.author_id,
         v.created_at
  FROM page_version v
  JOIN page p ON p.id = v.page_id
  WHERE p.slug = $1
  ORDER BY v.version_number DESC
  LIMIT $2;
`;

const MAX_HISTORY_LIMIT = 500;

/**
 * A page's version history, newest first. Bodies are excluded — fetch a specific
 * version with {@link readVersion} when the content is actually needed.
 *
 * @throws {PageNotFoundError} if the page does not exist in this tenant.
 */
export async function pageHistory(uow: UnitOfWork, slug: string, limit = 50): Promise<HistoryEntry[]> {
  const capped = Math.min(Math.max(1, Math.trunc(limit)), MAX_HISTORY_LIMIT);
  const result = (await uow.client.query(HISTORY_SQL, [slug, capped])) as {
    rows: Array<{
      version_id: string;
      version_number: number;
      title: string;
      content_digest: string;
      author_type: AuthorType;
      author_id: string;
      created_at: Date;
    }>;
  };

  // An empty history is impossible for an existing page — creation always writes
  // version 1 — so zero rows means the page itself is absent.
  if (result.rows.length === 0) throw new PageNotFoundError(slug);

  return result.rows.map((r) => ({
    versionId: r.version_id,
    versionNumber: r.version_number,
    title: r.title,
    contentDigest: r.content_digest,
    authorType: r.author_type,
    authorId: r.author_id,
    createdAt: r.created_at,
  }));
}
