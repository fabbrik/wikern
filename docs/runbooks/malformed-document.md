# Malformed document

**§9.8 mode 8 · NOT reachable today — Epic 4 · Specification of intended behaviour**

## Expected behaviour when built

- Skip the document, record why, continue the sync. One unparseable file must not stop a 10,000-page
  ingestion.
- Route to a dead-letter queue with the source reference — **never the content** (NFR-24 applies to
  DLQs exactly as it does to logs and audit).
- Surface the skip to the tenant. A document silently missing from retrieval is indistinguishable
  from one that was never there, which is a support burden and a trust problem.
- **All ingested content is untrusted** (NFR-25): a malformed document is also the likeliest carrier
  of a prompt-injection payload. Parser failure is not a reason to relax the trust boundary.

## Related
NFR-24 · NFR-25 · NFR-38 · [oversized-document](oversized-document.md)
