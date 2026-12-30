# Permission change mid-flight

**§9.8 mode 17 · NOT reachable today — Epic 3 · Specification of intended behaviour**

Access is revoked while a retrieval or package assembly is already in progress. Called out separately
in §9.8 because it is the case a naive permission check misses entirely.

## Expected behaviour when built

- NFR-41: revocation propagates to **every read path** within 60 seconds, measured and alerted. The
  measurement now has somewhere to land (`wikern_dependency_failures_total` and the duration histogram
  are the seam), but the propagation itself does not exist yet.
- AD-24's version-fenced projections are the mechanism: a projection carries the permission version it
  was built against, so a stale projection is detectable rather than merely old.
- In-flight work re-checks at the point of delivery, not only at the point of request. A package
  assembled before revocation must not be delivered after it.
- Already-delivered packages are outside the revocation boundary and this is **disclosed to the
  customer in writing** (FR-238's residual). Pretending otherwise would be the more damaging choice.

## Related
NFR-41 · AD-24 · AD-4 · [permission-service-fails](permission-service-fails.md)
