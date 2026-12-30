/**
 * Typed relationships between pages.
 *
 * Links belong to a version, not to a page (see migration 0010). The consequence
 * worth stating: adding a link is an EDIT, so it produces a new version. That is
 * deliberate. A link is part of what a page says, and letting the graph change
 * without changing the page would make a traversal an agent performed last week
 * unreproducible — which defeats the point of versioning the content at all.
 *
 * So the write path here attaches links to a version the caller has just created.
 * There is no `addLinkToPage` that mutates the current version in place, because
 * the database would reject it and because it would be wrong.
 */

import { newId, type UnitOfWork } from '@wikern/shared';
import { InvalidPageError, PageNotFoundError } from './errors.ts';

export interface Link {
  readonly id: string;
  readonly fromVersionId: string;
  readonly toPageId: string;
  readonly toSlug: string;
  readonly relation: string;
  readonly createdAt: Date;
}

/** A page pointing at the page under inspection. */
export interface Backlink {
  readonly fromPageId: string;
  readonly fromSlug: string;
  readonly fromVersionId: string;
  readonly fromVersionNumber: number;
  readonly relation: string;
  /** True when the linking version is that page's current version. */
  readonly isCurrent: boolean;
}

const RELATION_RE = /^[a-z0-9][a-z0-9_-]*$/;
const MAX_RELATION_LENGTH = 100;
const MAX_LINK_DEPTH = 5;
const MAX_LINKS_PER_VERSION = 500;

const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === UNIQUE_VIOLATION;
}

const INSERT_LINK_SQL = `
  INSERT INTO page_link (id, tenant_id, from_version_id, to_page_id, relation)
  VALUES ($1, $2, $3, $4, $5);
`;

const RESOLVE_SLUG_SQL = `SELECT id FROM page WHERE slug = $1;`;

const OWNING_PAGE_SQL = `SELECT page_id FROM page_version WHERE id = $1;`;

const LINK_COUNT_SQL = `SELECT count(*)::int AS n FROM page_link WHERE from_version_id = $1;`;

/**
 * Attach a link from a version to a page, addressed by slug.
 *
 * @throws {PageNotFoundError} if either endpoint is absent in this tenant.
 * @throws {InvalidPageError} for a malformed relation, a self-link, or too many links.
 */
export async function addLink(
  uow: UnitOfWork,
  input: { fromVersionId: string; toSlug: string; relation: string },
): Promise<Link> {
  if (!RELATION_RE.test(input.relation) || input.relation.length > MAX_RELATION_LENGTH) {
    throw new InvalidPageError(
      `invalid relation ${JSON.stringify(input.relation)}: lowercase letters, digits, ` +
        'hyphens and underscores only',
    );
  }

  const owner = (await uow.client.query(OWNING_PAGE_SQL, [input.fromVersionId])) as {
    rows: Array<{ page_id: string }>;
  };
  const fromPageId = owner.rows[0]?.page_id;
  if (fromPageId === undefined) throw new PageNotFoundError(input.fromVersionId);

  const target = (await uow.client.query(RESOLVE_SLUG_SQL, [input.toSlug])) as { rows: Array<{ id: string }> };
  const toPageId = target.rows[0]?.id;
  if (toPageId === undefined) throw new PageNotFoundError(input.toSlug);

  // The self-link rule that migration 0010 deliberately does not enforce: a CHECK
  // constraint cannot compare the version's owning page against the target, since
  // that requires reading another table. This is that check, in the one place that
  // already holds both ids.
  if (fromPageId === toPageId) {
    throw new InvalidPageError(`page ${input.toSlug} cannot link to itself`);
  }

  // A bound on fan-out. An agent generating links in a loop is a realistic failure
  // mode, and an unbounded version turns every traversal into a scan.
  const count = (await uow.client.query(LINK_COUNT_SQL, [input.fromVersionId])) as {
    rows: Array<{ n: number }>;
  };
  if ((count.rows[0]?.n ?? 0) >= MAX_LINKS_PER_VERSION) {
    throw new InvalidPageError(`version already has the maximum of ${MAX_LINKS_PER_VERSION} links`);
  }

  const id = newId();
  try {
    await uow.client.query(INSERT_LINK_SQL, [id, uow.tenantId, input.fromVersionId, toPageId, input.relation]);
  } catch (error) {
    // Same (from, to, relation) twice is idempotent rather than an error: an agent
    // retrying a partially-applied edit should converge, not fail.
    if (isUniqueViolation(error)) {
      const existing = (await uow.client.query(
        `SELECT id, created_at FROM page_link
          WHERE from_version_id = $1 AND to_page_id = $2 AND relation = $3;`,
        [input.fromVersionId, toPageId, input.relation],
      )) as { rows: Array<{ id: string; created_at: Date }> };
      const row = existing.rows[0];
      if (row !== undefined) {
        return {
          id: row.id,
          fromVersionId: input.fromVersionId,
          toPageId,
          toSlug: input.toSlug,
          relation: input.relation,
          createdAt: row.created_at,
        };
      }
    }
    throw error;
  }

  return {
    id,
    fromVersionId: input.fromVersionId,
    toPageId,
    toSlug: input.toSlug,
    relation: input.relation,
    createdAt: new Date(),
  };
}

const OUTBOUND_SQL = `
  SELECT l.id,
         l.from_version_id,
         l.to_page_id,
         p.slug AS to_slug,
         l.relation,
         l.created_at
  FROM page_link l
  JOIN page p ON p.id = l.to_page_id
  WHERE l.from_version_id = $1
  ORDER BY l.relation, p.slug;
`;

/** Links declared by a specific version. */
export async function outboundLinks(uow: UnitOfWork, fromVersionId: string): Promise<Link[]> {
  const result = (await uow.client.query(OUTBOUND_SQL, [fromVersionId])) as {
    rows: Array<{
      id: string;
      from_version_id: string;
      to_page_id: string;
      to_slug: string;
      relation: string;
      created_at: Date;
    }>;
  };
  return result.rows.map((r) => ({
    id: r.id,
    fromVersionId: r.from_version_id,
    toPageId: r.to_page_id,
    toSlug: r.to_slug,
    relation: r.relation,
    createdAt: r.created_at,
  }));
}

const BACKLINKS_SQL = `
  SELECT src.id                        AS from_page_id,
         src.slug                      AS from_slug,
         v.id                          AS from_version_id,
         v.version_number              AS from_version_number,
         l.relation,
         (cur.version_id = v.id)       AS is_current
  FROM page target
  JOIN page_link l    ON l.to_page_id = target.id
  JOIN page_version v ON v.id = l.from_version_id
  JOIN page src       ON src.id = v.page_id
  LEFT JOIN page_current cur ON cur.page_id = src.id
  WHERE target.slug = $1
  ORDER BY src.slug, v.version_number DESC;
`;

/**
 * Pages pointing at this one.
 *
 * Includes links from historical versions, flagged via `isCurrent`. Filtering them
 * out here would be the wrong default: "which page used to depend on this?" is
 * exactly the question a change-impact review asks, and it is unanswerable if the
 * query silently drops superseded versions.
 */
export async function backlinks(uow: UnitOfWork, slug: string): Promise<Backlink[]> {
  const result = (await uow.client.query(BACKLINKS_SQL, [slug])) as {
    rows: Array<{
      from_page_id: string;
      from_slug: string;
      from_version_id: string;
      from_version_number: number;
      relation: string;
      is_current: boolean | null;
    }>;
  };
  return result.rows.map((r) => ({
    fromPageId: r.from_page_id,
    fromSlug: r.from_slug,
    fromVersionId: r.from_version_id,
    fromVersionNumber: r.from_version_number,
    relation: r.relation,
    isCurrent: r.is_current === true,
  }));
}

/**
 * Walk outward from a page through current versions, breadth-first.
 *
 * Bounded by {@link MAX_LINK_DEPTH} and by a visited set. Both matter: knowledge
 * graphs contain cycles as a matter of course (A depends on B, B references A),
 * and an unbounded traversal in a retrieval hot path is how a context assembler
 * ends up pulling the entire corpus into a prompt.
 *
 * Uses a recursive CTE rather than N round trips, because the depth is small and
 * the alternative is a latency multiplier on every context assembly.
 */
const TRAVERSE_SQL = `
  WITH RECURSIVE reachable AS (
    SELECT p.id AS page_id, p.slug, 0 AS depth
    FROM page p
    WHERE p.slug = $1

    UNION

    SELECT nxt.id, nxt.slug, r.depth + 1
    FROM reachable r
    JOIN page_current cur ON cur.page_id = r.page_id
    JOIN page_link l      ON l.from_version_id = cur.version_id
    JOIN page nxt         ON nxt.id = l.to_page_id
    WHERE r.depth < $2
  )
  SELECT page_id, slug, min(depth) AS depth
  FROM reachable
  GROUP BY page_id, slug
  ORDER BY depth, slug;
`;

export interface ReachablePage {
  readonly pageId: string;
  readonly slug: string;
  readonly depth: number;
}

/**
 * Pages reachable from `slug` within `depth` hops, following current versions.
 *
 * @throws {InvalidPageError} if depth exceeds {@link MAX_LINK_DEPTH}.
 * @throws {PageNotFoundError} if the starting page does not exist.
 */
export async function traverse(uow: UnitOfWork, slug: string, depth = 2): Promise<ReachablePage[]> {
  const requested = Math.trunc(depth);
  if (requested < 0 || requested > MAX_LINK_DEPTH) {
    throw new InvalidPageError(`depth must be between 0 and ${MAX_LINK_DEPTH}, got ${depth}`);
  }

  const result = (await uow.client.query(TRAVERSE_SQL, [slug, requested])) as {
    rows: Array<{ page_id: string; slug: string; depth: number }>;
  };

  // The anchor term returns the starting page itself, so zero rows means it is absent.
  if (result.rows.length === 0) throw new PageNotFoundError(slug);

  return result.rows.map((r) => ({ pageId: r.page_id, slug: r.slug, depth: r.depth }));
}

export { MAX_LINK_DEPTH, MAX_LINKS_PER_VERSION };
