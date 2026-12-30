/**
 * @wikern/knowledge — public interface.
 *
 * Sole writer (AD-9) of: page, page_version, page_current, page_link.
 *
 * Only this file is exported. Implementation lives in ./internal and is not
 * reachable from other packages — see package.json "exports".
 *
 * The one invariant every consumer may rely on: **a page version is immutable.**
 * Editing a page appends a version; nothing rewrites one. The database enforces
 * this with a trigger (migration 0010) rather than trusting this package, because
 * everything derived from a version — search rows, embeddings, retrieval receipts
 * — is only meaningful if the version beneath it cannot change.
 */
export {
  createPage,
  editPage,
  readPage,
  readVersion,
  pageHistory,
  listPages,
  type Author,
  type AuthorType,
  type PageVersion,
  type PageSummary,
  type HistoryEntry,
} from './internal/pages.ts';

export {
  addLink,
  outboundLinks,
  backlinks,
  traverse,
  MAX_LINK_DEPTH,
  MAX_LINKS_PER_VERSION,
  type Link,
  type Backlink,
  type ReachablePage,
} from './internal/links.ts';

export {
  PageNotFoundError,
  SlugConflictError,
  InvalidPageError,
  StaleEditError,
} from './internal/errors.ts';

export const MODULE_NAME = 'knowledge' as const;
