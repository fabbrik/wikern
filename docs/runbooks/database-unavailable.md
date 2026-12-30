# Database unavailable

**§9.8 mode 5 · Reachable today · Severity: total outage**

Postgres holds every write path, the outbox, the audit ledger and the retention state. There is no
degraded read mode: AD-9 makes it the single writer, and NFR-13 does not list the database among the
components the system may operate without.

## Detect

- `GET /api/v1/ready` → 503 with `{"name":"postgres","state":"unavailable"}`
- `wikern_dependency_failures_total{dependency="postgres"}` climbing
- API logs: connection errors carrying the correlation id of each affected request

## Expected behaviour

- Readiness fails, so instances leave rotation while the process keeps running. **Liveness stays
  green on purpose** — restarting the API does not fix a database outage and destroys warm state.
- Requests return the standard error shape with `retryable: true` and a 5xx status. No stack, SQL or
  connection detail crosses the boundary.
- Writes fail whole. AD-13 and AD-25 mean the effect and its event are in one transaction, so a
  failed write leaves no orphan event and no partial audit.

## Respond

1. Confirm scope: is it one instance or all of them? Compare readiness across instances.
2. Check the database itself before touching the application — connection limits are the usual cause
   (`SELECT count(*) FROM pg_stat_activity;` against `max_connections`).
3. If connections are exhausted, look for a leaked pool: the API caps at 10 per instance.
4. Do **not** restart API instances to "clear" the problem. They will fail readiness and rejoin
   automatically once the database returns.

## Recover

Readiness turns green on its own. Then verify the ledger caught up:

```sql
SELECT count(*) FROM outbox WHERE kind = 'audit' AND published_at IS NULL;
```

A backlog is expected and drains via the chainer. A backlog that does **not** drain is
[audit-service-fails](audit-service-fails.md).

## Related

NFR-13 (degradation order) · NFR-10 (availability) · AD-9 · [audit-service-fails](audit-service-fails.md)
