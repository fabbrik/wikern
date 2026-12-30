# Runbooks

**NFR-37: a documented runbook for every §9.8 failure mode.**

The original planning baseline (PRD §9.8, not the current [product scope](../PRD.md)) names **eighteen** failure modes. All eighteen have a runbook here, including the ones whose
subsystem does not exist yet — deliberately. A runbook written when the subsystem is built is written
by someone who already knows how it fails; a runbook written now records the *designed* behaviour, and
the gap between the two is worth seeing at review time.

Each runbook states plainly whether it is **reachable today**. A runbook for an unbuilt subsystem is a
specification of intended failure handling, not operational guidance, and is labelled as such.

## The eighteen modes

| # | Failure mode | Runbook | Reachable today |
|---|---|---|---|
| 1 | Model provider unavailable | [model-provider-unavailable](model-provider-unavailable.md) | No — Epic 6 |
| 2 | Embedding provider unavailable | [embedding-provider-unavailable](embedding-provider-unavailable.md) | No — Epic 5 |
| 3 | Search unavailable | [search-unavailable](search-unavailable.md) | **Yes** — PostgreSQL query failures; separate service planned |
| 4 | Vector index unavailable | [vector-index-unavailable](vector-index-unavailable.md) | No — Epic 5 |
| 5 | Database unavailable | [database-unavailable](database-unavailable.md) | **Yes** |
| 6 | Connector authentication expired | [connector-auth-expired](connector-auth-expired.md) | No — Epic 4 |
| 7 | Partial ingestion | [partial-ingestion](partial-ingestion.md) | No — Epic 4 |
| 8 | Malformed document | [malformed-document](malformed-document.md) | No — Epic 4 |
| 9 | Oversized document | [oversized-document](oversized-document.md) | No — Epic 4 |
| 10 | Token budget exceeded | [token-budget-exceeded](token-budget-exceeded.md) | No — Epic 6 |
| 11 | Empty retrieval | [empty-retrieval](empty-retrieval.md) | **Yes** — ordinary no-match queries; permission-filtered cases planned |
| 12 | Conflicting sources | [conflicting-sources](conflicting-sources.md) | No — Epic 6 |
| 13 | Permission service fails | [permission-service-fails](permission-service-fails.md) | No — Epic 3 (in-process action-level resolution and local user sessions exist per ADR 0003/0004) |
| 14 | Audit service fails | [audit-service-fails](audit-service-fails.md) | **Yes** |
| 15 | Notification delivery fails | [notification-delivery-fails](notification-delivery-fails.md) | No — Epic 8 |
| 16 | Billing service fails | [billing-service-fails](billing-service-fails.md) | No — Epic 8 |
| 17 | Permission change mid-flight | [permission-change-mid-flight](permission-change-mid-flight.md) | No — Epic 3 (next-call role/revocation/session-logout changes exist; projections/delivery re-check do not) |
| 18 | Cache invalidation storm | [cache-invalidation-storm](cache-invalidation-storm.md) | No — Epic 7 |

## Standing facts for every incident

- **Correlation id** is on every log line and every response header (`x-wikern-correlation-id`).
  It is also recorded in the audit ledger, so a request can be followed from log to evidence.
- **Trace id** (`traceparent`) joins work that spans several requests. Note the difference: one trace,
  many correlation ids.
- **Metrics**: `GET /api/v1/metrics` — `wikern_http_requests_total`,
  `wikern_http_request_duration_seconds`, `wikern_dependency_failures_total`.
- **Readiness**: `GET /api/v1/ready` returns 503 with a per-dependency breakdown. Use it first.
- **Liveness**: `GET /api/v1/health` — process only, deliberately checks nothing external.

## What is NOT yet available, and matters during an incident

- **No alerting.** Metrics are emitted; nothing pages anyone. An operator must be watching.
- **No log aggregation.** Service logs are structured JSON (MCP diagnostics use stderr to preserve its stdio protocol); correlating across containers is manual.
- **No trace backend.** Trace context propagates and is logged, but no spans are exported.
- **No dashboards.**

These are honest gaps, not oversights: Story 1.8 delivers the *emission* baseline. Consuming it is a
deployment concern that arrives with the pipeline work (R-15).
