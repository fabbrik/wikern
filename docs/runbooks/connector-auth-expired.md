# Connector authentication expired

**§9.8 mode 6 · NOT reachable today — Epic 4 · Specification of intended behaviour**

## Expected behaviour when built

- Sync stops for that connector only. Other connectors and every other tenant are unaffected.
- The tenant administrator is notified — this is the failure mode a user can actually fix, and the
  only correct response is to ask them to.
- **Already-ingested content stays retrievable.** Expired credentials do not invalidate what was
  legitimately synced earlier; but see [permission-change-mid-flight](permission-change-mid-flight.md),
  because expiry is not the same as revocation.
- Retry with backoff is wrong here and must not be used: credentials do not un-expire, and retrying
  can trip source-side lockouts.

## Related
NFR-38 · FR-212 · [partial-ingestion](partial-ingestion.md)
