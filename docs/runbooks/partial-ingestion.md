# Partial ingestion

**§9.8 mode 7 · NOT reachable today — Epic 4 · Specification of intended behaviour**

A sync that ingests 800 of 1,000 pages and stops.

## Expected behaviour when built

- **A partially ingested document is not retrievable.** Retrieving half a document produces citations
  that resolve to content the user never had in full — NFR-26 makes an unresolvable citation a defect,
  and a partial one is worse because it looks fine.
- Resume from a durable cursor rather than restarting: idempotency keys per source document (NFR-12)
  make re-running the whole sync safe but expensive.
- The tenant sees ingestion progress and its incompleteness. Silent partial success is the failure
  mode that erodes trust in retrieval quality.

## Related
NFR-12 · NFR-26 · [malformed-document](malformed-document.md) · [connector-auth-expired](connector-auth-expired.md)
