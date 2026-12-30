# Embedding provider unavailable

**§9.8 mode 2 · NOT reachable today — Epic 5 · Specification of intended behaviour**

## Expected behaviour when built

- **Ingestion pauses; it does not drop.** Work stays queued (NFR-9: burst absorbed by queueing
  without dropping work) and resumes when the provider returns.
- **Search keeps working** on already-indexed content. Newly ingested pages are simply not yet
  retrievable — a visible, explainable gap rather than a silent one.
- Embedding is idempotent per chunk version (NFR-12), so replay after recovery cannot duplicate.
- A partially embedded document must not become searchable: half a document is a citation hazard.

## Detect

Queue depth for the embedding job, plus `wikern_dependency_failures_total{dependency="embedding_provider"}`.

## Related
NFR-9 · NFR-12 · [partial-ingestion](partial-ingestion.md) · [vector-index-unavailable](vector-index-unavailable.md)
