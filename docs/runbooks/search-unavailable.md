# Search unavailable

**§9.8 mode 3 · Reachable today as a PostgreSQL query failure; independent search-service recovery remains planned (Epic 5).**

## Current behavior

Lexical search runs in PostgreSQL. A lexical query error propagates as a failed operation; it does not become an empty result. Check API/worker logs and [database availability](database-unavailable.md) first. There is no separately deployed search service to restart.

The retrieval package supports an optional embedder and can report lexical fallback when its semantic leg fails. No embedder is bundled with the HTTP/MCP defaults. The broader degradation and publishing behavior below is planned.

## Expected behaviour when built

- Retrieval degrades to whatever retrieval strategies remain (NFR-13 permits operating without
  reranking and without the graph). If no strategy remains, the request fails rather than returning
  an empty result set — see [empty-retrieval](empty-retrieval.md) for why that distinction matters.
- Authoring, approval and publishing are unaffected: they do not depend on search.

## The trap

An unavailable search that returns zero results is indistinguishable, to the caller, from a genuine
empty retrieval. The two **must** be distinguishable in logs and metrics even though FR-212 requires
the user-visible response to reveal nothing about existence.

## Related
NFR-13 · [empty-retrieval](empty-retrieval.md) · [vector-index-unavailable](vector-index-unavailable.md)
