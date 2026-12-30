/**
 * Retrieval receipts — a record of what one search returned.
 *
 * A result alone is not evidence: pages keep changing, and "what did the agent
 * see when it answered?" must stay answerable after the wiki moves on. A receipt
 * stores the query, the mode (so lexical-only is never mistaken for hybrid), and
 * the ordered version ids that were returned. Handing those ids back to
 * `readVersion` in @wikern/knowledge reconstructs the exact content — that is what
 * makes a citation verifiable rather than merely displayed.
 *
 * Written by the retrieval module, which is the sole writer (AD-9) of
 * retrieval_receipt and retrieval_receipt_hit (migration 0012).
 */

import { newId, type UnitOfWork } from '@wikern/shared';
import type { SearchResult, SearchMode } from './search.ts';

export interface ReceiptHit {
  readonly rank: number;
  readonly versionId: string;
  readonly slug: string;
  readonly title: string;
  readonly versionNumber: number;
  readonly score: number;
  readonly lexicalRank: number | null;
  readonly semanticRank: number | null;
}

export interface RetrievalReceipt {
  readonly id: string;
  readonly query: string;
  readonly mode: SearchMode;
  readonly degradedReason: string | null;
  readonly createdAt: Date;
  readonly hits: readonly ReceiptHit[];
}

export class ReceiptNotFoundError extends Error {
  readonly code = 'receipt_not_found' as const;
  readonly ref: string;

  constructor(ref: string) {
    super(`retrieval receipt not found: ${ref}`);
    this.name = 'ReceiptNotFoundError';
    this.ref = ref;
  }
}

const INSERT_RECEIPT_SQL = `
  INSERT INTO retrieval_receipt (id, tenant_id, query, mode, degraded_reason)
  VALUES ($1, $2, $3, $4, $5)
  RETURNING id, query, mode, degraded_reason, created_at;
`;

const INSERT_HIT_SQL = `
  INSERT INTO retrieval_receipt_hit (
    id, tenant_id, receipt_id, version_id, rank, score, lexical_rank, semantic_rank
  )
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8);
`;

const SELECT_RECEIPT_SQL = `
  SELECT id, query, mode, degraded_reason, created_at
  FROM retrieval_receipt
  WHERE id = $1;
`;

const SELECT_HITS_SQL = `
  SELECT h.rank,
         h.version_id,
         h.score,
         h.lexical_rank,
         h.semantic_rank,
         p.slug,
         v.title,
         v.version_number
  FROM retrieval_receipt_hit h
  JOIN page_version v ON v.id = h.version_id
  JOIN page p ON p.id = v.page_id
  WHERE h.receipt_id = $1
  ORDER BY h.rank;
`;

/**
 * Persist one search result as a receipt. Runs in the caller's unit of work, so
 * the receipt commits with whatever answer the caller records alongside it.
 */
export async function recordReceipt(
  uow: UnitOfWork,
  input: { query: string; result: SearchResult },
): Promise<RetrievalReceipt> {
  const id = newId();
  const inserted = (await uow.client.query(INSERT_RECEIPT_SQL, [
    id,
    uow.tenantId,
    input.query,
    input.result.mode,
    input.result.degradedReason ?? null,
  ])) as {
    rows: Array<{
      id: string;
      query: string;
      mode: SearchMode;
      degraded_reason: string | null;
      created_at: Date;
    }>;
  };
  const row = inserted.rows[0];
  if (row === undefined) throw new Error('retrieval receipt could not be stored');

  const hits: ReceiptHit[] = [];
  for (let i = 0; i < input.result.hits.length; i += 1) {
    const hit = input.result.hits[i]!;
    const rank = i + 1;
    await uow.client.query(INSERT_HIT_SQL, [
      newId(),
      uow.tenantId,
      id,
      hit.versionId,
      rank,
      hit.score,
      hit.lexicalRank,
      hit.semanticRank,
    ]);
    hits.push({
      rank,
      versionId: hit.versionId,
      slug: hit.slug,
      title: hit.title,
      versionNumber: hit.versionNumber,
      score: hit.score,
      lexicalRank: hit.lexicalRank,
      semanticRank: hit.semanticRank,
    });
  }

  return {
    id: row.id,
    query: row.query,
    mode: row.mode,
    degradedReason: row.degraded_reason,
    createdAt: row.created_at,
    hits,
  };
}

/** Read a receipt by id, including the version ids it recorded. */
export async function readReceipt(uow: UnitOfWork, receiptId: string): Promise<RetrievalReceipt> {
  const receiptRows = (await uow.client.query(SELECT_RECEIPT_SQL, [receiptId])) as {
    rows: Array<{
      id: string;
      query: string;
      mode: SearchMode;
      degraded_reason: string | null;
      created_at: Date;
    }>;
  };
  const row = receiptRows.rows[0];
  if (row === undefined) throw new ReceiptNotFoundError(receiptId);

  const hitRows = (await uow.client.query(SELECT_HITS_SQL, [receiptId])) as {
    rows: Array<{
      rank: number;
      version_id: string;
      slug: string;
      title: string;
      version_number: number;
      score: number;
      lexical_rank: number | null;
      semantic_rank: number | null;
    }>;
  };

  return {
    id: row.id,
    query: row.query,
    mode: row.mode,
    degradedReason: row.degraded_reason,
    createdAt: row.created_at,
    hits: hitRows.rows.map((h) => ({
      rank: h.rank,
      versionId: h.version_id,
      slug: h.slug,
      title: h.title,
      versionNumber: h.version_number,
      score: h.score,
      lexicalRank: h.lexical_rank,
      semanticRank: h.semantic_rank,
    })),
  };
}
