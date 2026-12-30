/**
 * Hybrid search: Postgres full-text and pgvector similarity, fused.
 *
 * Two legs, run independently, combined with Reciprocal Rank Fusion. Fusion
 * happens here rather than in a dedicated search engine — the interfaces stay
 * narrow enough that swapping in one later is an adapter, not a rewrite.
 *
 * Why RRF rather than a weighted sum of the two scores: `ts_rank` and cosine
 * distance are not on a common scale and their distributions differ by corpus, so
 * any fixed weighting is tuned to one dataset and wrong on the next. RRF uses only
 * the RANK a document achieved in each leg, which makes it scale-free and
 * essentially tuning-free — the property that matters when the corpus is somebody
 * else's and you never see it.
 *
 * AD-10 note: this package may not import @wikern/knowledge, so it queries the
 * page tables directly and returns identifiers plus a snippet. A caller wanting
 * full content calls `readVersion` in the knowledge package with the version ids
 * returned here. That split is the declared architecture, and it keeps retrieval
 * from becoming a second, divergent reader of page content.
 */

import type { UnitOfWork } from '@wikern/shared';
import { toVectorLiteral, type Embedder } from './embedder.ts';

/** Which legs actually contributed. Reported so lexical-only is never mistaken for hybrid. */
export type SearchMode = 'hybrid' | 'lexical' | 'semantic';

export interface SearchHit {
  readonly pageId: string;
  readonly slug: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly title: string;
  /** Highlighted excerpt from the lexical leg; null for a semantic-only hit. */
  readonly snippet: string | null;
  /** Fused relevance. Comparable within one result set only — not an absolute score. */
  readonly score: number;
  /** 1-based rank in the lexical leg, or null if that leg did not return it. */
  readonly lexicalRank: number | null;
  /** 1-based rank in the semantic leg, or null if that leg did not return it. */
  readonly semanticRank: number | null;
}

export interface SearchResult {
  readonly hits: readonly SearchHit[];
  readonly mode: SearchMode;
  /**
   * Set when a configured embedder failed and the search degraded to lexical.
   * Surfaced rather than swallowed: silently returning worse results is how a
   * retrieval system loses trust it cannot win back.
   */
  readonly degradedReason?: string;
}

export interface SearchOptions {
  readonly limit?: number;
  /**
   * How many candidates each leg contributes before fusion. Larger values let a
   * document ranked poorly by one leg still surface if the other ranks it well;
   * the cost is a bigger intermediate set. 50 is comfortably above the usual
   * limit of 10–20, which is where fusion has something to work with.
   */
  readonly candidatesPerLeg?: number;
  readonly embedder?: Embedder;
}

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;
const DEFAULT_CANDIDATES = 50;
const MAX_CANDIDATES = 500;

/**
 * The RRF smoothing constant, from Cormack et al. (2009), where 60 was found to
 * work well across collections without per-collection tuning.
 *
 * It damps the influence of the very top ranks: without it, rank 1 scores 1.0 and
 * rank 2 scores 0.5, so one leg's top hit would dominate any amount of agreement
 * from the other leg. With k=60 the gap between adjacent ranks is small, and a
 * document both legs rank moderately well beats one that a single leg loves.
 * That is the entire point of fusing.
 */
const RRF_K = 60;

/** Lexical leg. `websearch_to_tsquery` accepts quoted phrases and OR/-, and never throws on bad syntax. */
const LEXICAL_SQL = `
  SELECT p.id             AS page_id,
         p.slug           AS slug,
         v.id             AS version_id,
         v.version_number AS version_number,
         v.title          AS title,
         ts_headline('english', v.body, websearch_to_tsquery('english', $1),
                     'MaxFragments=1, MaxWords=30, MinWords=10, StartSel=<<, StopSel=>>') AS snippet
  FROM page_version v
  JOIN page_current c ON c.version_id = v.id
  JOIN page p         ON p.id = v.page_id
  WHERE v.search_vector @@ websearch_to_tsquery('english', $1)
  ORDER BY ts_rank(v.search_vector, websearch_to_tsquery('english', $1)) DESC, v.id
  LIMIT $2;
`;

/**
 * Semantic leg.
 *
 * `<=>` is pgvector's cosine distance and is what the HNSW index in 0011 was
 * built for; using any other operator here would silently fall back to a
 * sequential scan.
 *
 * Both legs join through page_current, so search returns only what a page
 * currently says. Historical versions remain addressable by id — that is what
 * receipts and `readVersion` are for — but they must not compete for relevance,
 * or a page edited ten times would crowd out every other result with its own past.
 */
const SEMANTIC_SQL = `
  SELECT p.id             AS page_id,
         p.slug           AS slug,
         v.id             AS version_id,
         v.version_number AS version_number,
         v.title          AS title
  FROM page_version_embedding e
  JOIN page_version v ON v.id = e.version_id
  JOIN page_current c ON c.version_id = v.id
  JOIN page p         ON p.id = v.page_id
  WHERE e.model = $2
  ORDER BY e.embedding <=> $1::vector, v.id
  LIMIT $3;
`;

interface LegRow {
  page_id: string;
  slug: string;
  version_id: string;
  version_number: number;
  title: string;
  snippet?: string;
}

function clamp(value: number | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback;
  return Math.min(Math.max(1, Math.trunc(value)), max);
}

/**
 * Search the current version of every page.
 *
 * Runs whichever legs are available and fuses them. With no embedder, or when the
 * embedder throws, the result is lexical-only and `mode` says so.
 *
 * Returns an empty result for a blank query rather than every page: an agent
 * sending an empty string has a bug, and answering it with the whole corpus turns
 * that bug into a context-window flood.
 */
export async function search(uow: UnitOfWork, query: string, options: SearchOptions = {}): Promise<SearchResult> {
  const trimmed = query.trim();
  const limit = clamp(options.limit, DEFAULT_LIMIT, MAX_LIMIT);
  const candidates = clamp(options.candidatesPerLeg, DEFAULT_CANDIDATES, MAX_CANDIDATES);

  if (trimmed === '') {
    return { hits: [], mode: options.embedder === undefined ? 'lexical' : 'hybrid' };
  }

  const lexical = (await uow.client.query(LEXICAL_SQL, [trimmed, candidates])) as { rows: LegRow[] };

  let semanticRows: LegRow[] = [];
  let degradedReason: string | undefined;

  if (options.embedder !== undefined) {
    try {
      const vector = toVectorLiteral(await options.embedder.embed(trimmed));
      const semantic = (await uow.client.query(SEMANTIC_SQL, [
        vector,
        options.embedder.model,
        candidates,
      ])) as { rows: LegRow[] };
      semanticRows = semantic.rows;
    } catch (error) {
      // The semantic leg is an enhancement. An embedding provider being down
      // should cost result quality, not availability — but the caller is told,
      // because "quietly worse" is the failure mode that erodes trust in a
      // retrieval system fastest.
      degradedReason = `semantic leg unavailable: ${(error as Error).message}`;
    }
  }

  const mode: SearchMode =
    options.embedder === undefined || degradedReason !== undefined ? 'lexical' : 'hybrid';

  const fused = fuse(lexical.rows, semanticRows).slice(0, limit);

  return degradedReason === undefined
    ? { hits: fused, mode }
    : { hits: fused, mode, degradedReason };
}

/**
 * Reciprocal Rank Fusion.
 *
 * score(d) = Σ 1 / (k + rank_leg(d)) over the legs that returned d.
 *
 * Keyed by version id rather than page id: both legs join through page_current,
 * so one page yields at most one version, and the version id is what a receipt
 * will later need to record.
 */
function fuse(lexicalRows: readonly LegRow[], semanticRows: readonly LegRow[]): SearchHit[] {
  const byVersion = new Map<
    string,
    { row: LegRow; score: number; lexicalRank: number | null; semanticRank: number | null }
  >();

  lexicalRows.forEach((row, i) => {
    byVersion.set(row.version_id, {
      row,
      score: 1 / (RRF_K + i + 1),
      lexicalRank: i + 1,
      semanticRank: null,
    });
  });

  semanticRows.forEach((row, i) => {
    const contribution = 1 / (RRF_K + i + 1);
    const existing = byVersion.get(row.version_id);
    if (existing === undefined) {
      byVersion.set(row.version_id, {
        row,
        score: contribution,
        lexicalRank: null,
        semanticRank: i + 1,
      });
      return;
    }
    existing.score += contribution;
    existing.semanticRank = i + 1;
  });

  return [...byVersion.values()]
    // Ties broken by version id so ordering is deterministic. Without it, two
    // documents with identical fused scores could swap places between identical
    // calls, which makes a retrieval receipt unreproducible for no reason.
    .sort((a, b) => b.score - a.score || a.row.version_id.localeCompare(b.row.version_id))
    .map(({ row, score, lexicalRank, semanticRank }) => ({
      pageId: row.page_id,
      slug: row.slug,
      versionId: row.version_id,
      versionNumber: row.version_number,
      title: row.title,
      snippet: row.snippet ?? null,
      score,
      lexicalRank,
      semanticRank,
    }));
}

export { RRF_K };
