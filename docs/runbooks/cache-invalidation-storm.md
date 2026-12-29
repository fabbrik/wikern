# Cache invalidation storm

**§9.8 mode 18 · NOT reachable today — Epic 7 · Specification of intended behaviour**

A broad permission or content change invalidates a large fraction of cached derived artifacts at once,
and every subsequent request rebuilds simultaneously.

## Expected behaviour when built

- Stagger invalidation rather than flushing wholesale. A single-keyed flush is what turns a change
  into an outage.
- Single-flight rebuilds: concurrent requests for the same key wait on one computation instead of
  each starting their own.
- **Correctness beats availability here.** Serving a stale permission-filtered result to avoid a
  stampede is a data leak, not a degradation. Stale *content* may be acceptable; stale *permissions*
  are not.
- FR-230: a cache hit extends the originating record's retention. A storm must not lose those
  extensions — the mechanism exists and is tested (`extendRetention`), and it raises only.

## Related
FR-210 · FR-230 · NFR-41 · [permission-change-mid-flight](permission-change-mid-flight.md)
