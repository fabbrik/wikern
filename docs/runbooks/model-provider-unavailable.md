# Model provider unavailable

**§9.8 mode 1 · NOT reachable today — Epic 6 · Specification of intended behaviour**

## Expected behaviour when built

- Retries with exponential backoff and jitter, then a circuit breaker (NFR-38). An unjittered retry
  storm against a recovering provider is how a brief outage becomes a long one.
- Degrades rather than fails: NFR-13 permits operating without the assistant. Retrieval and citation
  must still work — the platform's value is the governed context, not the generated prose.
- The user-visible error is subordinate to FR-212: it must not reveal which documents would have been
  retrieved.
- FR-243: a failed call must not cause content to be retained by the provider for retry.

## Detect

`wikern_dependency_failures_total{dependency="model_provider"}` and circuit-breaker state.

## Related
NFR-38 · NFR-13 · NFR-27 (per-tenant retention preference) · [token-budget-exceeded](token-budget-exceeded.md)
