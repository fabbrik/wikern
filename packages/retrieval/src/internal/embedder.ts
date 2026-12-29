/**
 * The seam between retrieval and whatever produces embeddings.
 *
 * Deliberately an interface with no implementation in this package. Two reasons,
 * and the second is the important one:
 *
 *  1. Embedding providers change often, and none of them belong in a retrieval
 *     module's dependency list.
 *  2. **Search must work with no embedder at all.** A project whose headline
 *     feature requires an API key before `docker compose up` does anything useful
 *     is a project nobody evaluates. With no embedder configured, `search` runs
 *     the lexical leg alone and says so in the result, rather than failing or —
 *     worse — silently returning nothing.
 *
 * That degradation is a designed behaviour, not a fallback bolted on later:
 * `SearchResult.mode` reports which legs actually ran, so a caller can never
 * mistake lexical-only results for hybrid ones.
 */

/** The vector width the schema fixes (migration 0011). */
export const EMBEDDING_DIMENSIONS = 1536;

export interface Embedder {
  /**
   * Identifier of the model producing these vectors, stored alongside each
   * vector so incomparable embeddings are never mixed in one similarity search.
   */
  readonly model: string;

  /**
   * Embed one text. Must return exactly {@link EMBEDDING_DIMENSIONS} numbers.
   *
   * Implementations should be resilient to their own transport failures: a
   * throw here degrades the search to lexical-only rather than failing the
   * request (see `search`).
   */
  embed(text: string): Promise<readonly number[]>;
}

export class EmbeddingDimensionError extends Error {
  readonly code = 'embedding_dimension_mismatch' as const;
  readonly expected: number;
  readonly actual: number;

  constructor(expected: number, actual: number) {
    super(`embedding has ${actual} dimensions, expected ${expected}`);
    this.name = 'EmbeddingDimensionError';
    this.expected = expected;
    this.actual = actual;
  }
}

/**
 * Render a vector in the text form pgvector parses: `[0.1,0.2,...]`.
 *
 * The value still crosses as a bound parameter and is cast in SQL — this only
 * produces the literal, it never concatenates it into a statement.
 *
 * Rejects non-finite values rather than letting `NaN` or `Infinity` reach the
 * database, where they would be accepted into the column and then quietly poison
 * every distance calculation against that row.
 */
export function toVectorLiteral(embedding: readonly number[]): string {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new EmbeddingDimensionError(EMBEDDING_DIMENSIONS, embedding.length);
  }
  for (const value of embedding) {
    if (!Number.isFinite(value)) {
      throw new EmbeddingDimensionError(EMBEDDING_DIMENSIONS, embedding.length);
    }
  }
  return `[${embedding.join(',')}]`;
}
