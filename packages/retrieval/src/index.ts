/**
 * @wikern/retrieval — public interface.
 *
 * Sole writer (AD-9) of: page_version_embedding, retrieval_receipt and
 * retrieval_receipt_hit (migration 0012).
 *
 * Only this file is exported. Implementation lives in ./internal and is not
 * reachable from other packages — see package.json "exports".
 *
 * Two properties callers may rely on:
 *
 *  - **Search never silently degrades.** `SearchResult.mode` reports which legs
 *    ran, and `degradedReason` is set when a configured embedder failed. Without
 *    an embedder, search is lexical-only and works — no API key required to run
 *    the project.
 *
 *  - **Results name versions, not pages.** Every hit carries the `versionId` it
 *    matched, which is what makes a retrieval reproducible after the page has
 *    moved on. Pass it to `readVersion` in @wikern/knowledge to recover exactly
 *    what was matched.
 *
 * AD-10: this package must not import @wikern/knowledge, so it returns identifiers
 * and a snippet rather than full page content. Resolving those ids is the
 * caller's job, which keeps one reader of page content rather than two that can
 * disagree.
 */
export {
  search,
  RRF_K,
  type SearchHit,
  type SearchResult,
  type SearchOptions,
  type SearchMode,
} from './internal/search.ts';

export {
  embedPending,
  pendingEmbeddingCount,
  type IndexResult,
} from './internal/indexer.ts';

export {
  EMBEDDING_DIMENSIONS,
  EmbeddingDimensionError,
  toVectorLiteral,
  type Embedder,
} from './internal/embedder.ts';

export {
  recordReceipt,
  readReceipt,
  ReceiptNotFoundError,
  type ReceiptHit,
  type RetrievalReceipt,
} from './internal/receipts.ts';

export const MODULE_NAME = 'retrieval' as const;
