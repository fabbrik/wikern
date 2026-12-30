/**
 * Keeping the semantic index in step with the corpus.
 *
 * The lexical index needs nothing here — it is a generated column, so Postgres
 * maintains it during the INSERT that writes a version (migration 0011).
 * Embeddings cannot work that way: they come from a model over a network, so
 * they arrive after the write.
 *
 * That gap is the "stale index" failure this project exists to avoid, so it is
 * made *visible* rather than assumed away. {@link pendingEmbeddingCount} reports
 * exactly how far behind the semantic index is, which lets a caller surface
 * "search is N pages behind" instead of quietly returning incomplete results.
 * A retrieval system that cannot say how fresh it is cannot be trusted about
 * anything else.
 *
 * Re-embedding is an upsert keyed by (version, model): running this repeatedly
 * converges, and a new model backfills alongside the old one without disturbing
 * it — so a model migration can proceed while search stays live on the old
 * vectors, then cut over when the backfill completes.
 */

import { newId, type UnitOfWork } from '@wikern/shared';
import { toVectorLiteral, type Embedder } from './embedder.ts';

const UPSERT_EMBEDDING_SQL = `
  INSERT INTO page_version_embedding (id, tenant_id, version_id, model, embedding)
  VALUES ($1, $2, $3, $4, $5::vector)
  ON CONFLICT (version_id, model) DO UPDATE
    SET embedding  = EXCLUDED.embedding,
        created_at = now();
`;

/**
 * Current versions with no embedding for this model.
 *
 * Restricted to current versions deliberately. Superseded versions are still
 * addressable by id and still readable through a receipt, but they are never
 * search candidates (see the join in search.ts), so embedding them would spend
 * money and index space on rows no query can reach.
 */
const PENDING_SQL = `
  SELECT v.id AS version_id, v.title, v.body
  FROM page_version v
  JOIN page_current c ON c.version_id = v.id
  LEFT JOIN page_version_embedding e
    ON e.version_id = v.id AND e.model = $1
  WHERE e.id IS NULL
  ORDER BY v.created_at
  LIMIT $2;
`;

const PENDING_COUNT_SQL = `
  SELECT count(*)::int AS n
  FROM page_version v
  JOIN page_current c ON c.version_id = v.id
  LEFT JOIN page_version_embedding e
    ON e.version_id = v.id AND e.model = $1
  WHERE e.id IS NULL;
`;

const DEFAULT_BATCH = 32;
const MAX_BATCH = 256;

export interface IndexResult {
  /** Versions embedded in this run. */
  readonly embedded: number;
  /** Versions attempted but failed; each is retried on the next run. */
  readonly failed: number;
  /** Still pending after this run — 0 means the semantic index is current. */
  readonly remaining: number;
}

/**
 * How many current versions lack an embedding for `model`.
 *
 * This is the freshness number. Expose it; do not hide it.
 */
export async function pendingEmbeddingCount(uow: UnitOfWork, model: string): Promise<number> {
  const result = (await uow.client.query(PENDING_COUNT_SQL, [model])) as { rows: Array<{ n: number }> };
  return result.rows[0]?.n ?? 0;
}

/**
 * Embed one batch of pending versions.
 *
 * Batched rather than draining the queue: each call is a bounded unit of work
 * inside one transaction, so a large backfill is many short transactions instead
 * of one long one holding locks and risking a timeout partway through.
 *
 * A failure on one version does not abandon the batch. Embedding providers fail
 * per-request — rate limits, one oversized document — and losing the other
 * thirty-one successes to one bad input would make backfill unable to make
 * progress past a single poison row.
 */
export async function embedPending(
  uow: UnitOfWork,
  embedder: Embedder,
  batchSize = DEFAULT_BATCH,
): Promise<IndexResult> {
  const size = Math.min(Math.max(1, Math.trunc(batchSize)), MAX_BATCH);

  const pending = (await uow.client.query(PENDING_SQL, [embedder.model, size])) as {
    rows: Array<{ version_id: string; title: string; body: string }>;
  };

  let embedded = 0;
  let failed = 0;

  for (const row of pending.rows) {
    try {
      // Title and body embedded together, matching what the lexical leg indexes.
      // Embedding the body alone loses pages whose subject is stated only in the
      // title, which is common for short reference pages.
      const vector = toVectorLiteral(await embedder.embed(`${row.title}\n\n${row.body}`));
      await uow.client.query(UPSERT_EMBEDDING_SQL, [
        newId(),
        uow.tenantId,
        row.version_id,
        embedder.model,
        vector,
      ]);
      embedded += 1;
    } catch {
      // Left pending on purpose: the next run picks it up again. Nothing is
      // recorded to mark it as attempted, so a transient failure self-heals and a
      // permanent one stays visible in the pending count rather than disappearing
      // into a dead-letter table nobody reads.
      failed += 1;
    }
  }

  return {
    embedded,
    failed,
    remaining: await pendingEmbeddingCount(uow, embedder.model),
  };
}
