# Search unavailable

**§9.8 mode 3 · NOT reachable today — Epic 5 · Specification of intended behaviour**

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
