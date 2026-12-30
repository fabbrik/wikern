/**
 * Hybrid search: fusion behaviour and graceful degradation.
 *
 * Runs against a fake connection rather than Postgres. The SQL itself is covered
 * by integration tests; what is worth isolating here is the ranking arithmetic
 * and the degradation paths, because both are easy to get subtly wrong and
 * neither failure is visible in the results — a mis-fused ranking still returns
 * plausible-looking documents, and a silently lexical-only search still returns
 * hits.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { search, RRF_K, EMBEDDING_DIMENSIONS, toVectorLiteral, EmbeddingDimensionError } from '@wikern/retrieval';
import type { Embedder } from '@wikern/retrieval';
import type { UnitOfWork } from '@wikern/shared';

interface Row {
  page_id: string;
  slug: string;
  version_id: string;
  version_number: number;
  title: string;
  snippet?: string;
}

function row(n: number, snippet?: string): Row {
  return snippet === undefined
    ? { page_id: `p${n}`, slug: `page-${n}`, version_id: `v${n}`, version_number: 1, title: `Title ${n}` }
    : { page_id: `p${n}`, slug: `page-${n}`, version_id: `v${n}`, version_number: 1, title: `Title ${n}`, snippet };
}

/**
 * A connection that answers the lexical query with one list and the semantic
 * query with another, distinguished by which SQL arrived. Records the statements
 * so a test can assert a leg never ran at all.
 */
function fakeUow(lexical: Row[], semantic: Row[]): UnitOfWork & { statements: string[] } {
  const statements: string[] = [];
  const client = {
    query(sql: string): Promise<unknown> {
      statements.push(sql);
      if (sql.includes('page_version_embedding')) return Promise.resolve({ rows: semantic });
      return Promise.resolve({ rows: lexical });
    },
  };
  return { client, tenantId: 't1', statements } as unknown as UnitOfWork & { statements: string[] };
}

const okEmbedder: Embedder = {
  model: 'fake-model',
  embed: () => Promise.resolve(new Array(EMBEDDING_DIMENSIONS).fill(0.01)),
};

test('with no embedder, searches lexically and reports the mode', async () => {
  const uow = fakeUow([row(1), row(2)], []);
  const result = await search(uow, 'deploy');

  assert.equal(result.mode, 'lexical');
  assert.equal(result.hits.length, 2);
  assert.equal(result.degradedReason, undefined);
  // The semantic leg must not run at all — not merely return nothing.
  assert.ok(!uow.statements.some((s) => s.includes('page_version_embedding')));
});

test('a document both legs rank moderately beats one only a single leg loves', async () => {
  // This is the property RRF exists for, and the reason a weighted score sum was
  // rejected: doc 2 is rank 1 in neither leg, but it is the only document both
  // legs agree on.
  const uow = fakeUow([row(1), row(2)], [row(3), row(2)]);
  const result = await search(uow, 'deploy', { embedder: okEmbedder });

  assert.equal(result.mode, 'hybrid');
  assert.equal(result.hits[0]?.versionId, 'v2');
  assert.equal(result.hits[0]?.lexicalRank, 2);
  assert.equal(result.hits[0]?.semanticRank, 2);
});

test('the fused score is the sum of both legs reciprocal ranks', async () => {
  const uow = fakeUow([row(1)], [row(1)]);
  const result = await search(uow, 'deploy', { embedder: okEmbedder });

  const expected = 1 / (RRF_K + 1) + 1 / (RRF_K + 1);
  assert.ok(Math.abs((result.hits[0]?.score ?? 0) - expected) < 1e-12);
});

test('a hit from only one leg records a null rank for the other', async () => {
  const uow = fakeUow([row(1)], [row(2)]);
  const result = await search(uow, 'deploy', { embedder: okEmbedder });

  const lexicalOnly = result.hits.find((h) => h.versionId === 'v1');
  const semanticOnly = result.hits.find((h) => h.versionId === 'v2');

  assert.equal(lexicalOnly?.semanticRank, null);
  assert.equal(semanticOnly?.lexicalRank, null);
  // A semantic-only hit has no lexical headline to show.
  assert.equal(semanticOnly?.snippet, null);
});

test('a failing embedder degrades to lexical and SAYS SO', async () => {
  // The failure this guards: returning fewer/worse results while still claiming
  // to be a hybrid search. Quietly worse is the outcome that destroys trust.
  const broken: Embedder = {
    model: 'broken',
    embed: () => Promise.reject(new Error('provider timeout')),
  };
  const uow = fakeUow([row(1)], []);
  const result = await search(uow, 'deploy', { embedder: broken });

  assert.equal(result.mode, 'lexical');
  assert.match(result.degradedReason ?? '', /provider timeout/);
  assert.equal(result.hits.length, 1);
});

test('an embedder returning the wrong dimensions degrades rather than corrupting the query', async () => {
  const wrongWidth: Embedder = { model: 'wrong', embed: () => Promise.resolve([0.1, 0.2]) };
  const uow = fakeUow([row(1)], []);
  const result = await search(uow, 'deploy', { embedder: wrongWidth });

  assert.equal(result.mode, 'lexical');
  assert.match(result.degradedReason ?? '', /dimensions/);
});

test('a blank query returns nothing rather than the entire corpus', async () => {
  // An agent sending an empty string has a bug; answering with every page turns
  // that bug into a context-window flood.
  const uow = fakeUow([row(1), row(2)], []);
  for (const query of ['', '   ', '\n\t']) {
    const result = await search(uow, query);
    assert.equal(result.hits.length, 0, `expected no hits for ${JSON.stringify(query)}`);
  }
  assert.equal(uow.statements.length, 0, 'a blank query must not reach the database');
});

test('limit caps the fused result set', async () => {
  const many = Array.from({ length: 40 }, (_, i) => row(i));
  const uow = fakeUow(many, []);
  const result = await search(uow, 'deploy', { limit: 5 });
  assert.equal(result.hits.length, 5);
});

test('ordering is deterministic when scores tie', async () => {
  // Both documents appear at the same rank in their respective legs, so their
  // fused scores are identical. Without a tiebreak the order would depend on Map
  // iteration and a receipt could not be reproduced.
  const first = await search(fakeUow([row(7)], [row(3)]), 'q', { embedder: okEmbedder });
  const second = await search(fakeUow([row(7)], [row(3)]), 'q', { embedder: okEmbedder });
  assert.deepEqual(
    first.hits.map((h) => h.versionId),
    second.hits.map((h) => h.versionId),
  );
  assert.deepEqual(first.hits.map((h) => h.versionId), ['v3', 'v7']);
});

test('toVectorLiteral rejects non-finite values before they reach the database', async () => {
  // NaN is accepted by the column and then poisons every distance calculation
  // against that row — a corruption with no error and no symptom except bad results.
  const withNaN = new Array(EMBEDDING_DIMENSIONS).fill(0.1);
  withNaN[5] = Number.NaN;
  assert.throws(() => toVectorLiteral(withNaN), EmbeddingDimensionError);

  const ok = new Array(EMBEDDING_DIMENSIONS).fill(0.5);
  assert.match(toVectorLiteral(ok), /^\[0\.5,/);
});
