# Audit service fails

**§9.8 mode 14 · Reachable today · Severity: high — evidence integrity**

NFR-40 says an audit failure blocks the audited operation. FR-237 and AD-17 make that survivable: the
audit entry is written to the **outbox, in the same transaction as the operation**, and chained
asynchronously afterwards. So "the audit service" is two distinct things that fail differently.

## The two failures, which are not the same

| | Journal write fails | Chainer is stopped or failing |
|---|---|---|
| What breaks | The operation itself | Nothing user-visible |
| User impact | Write is refused | None |
| Evidence at risk | No — nothing was written | No — entries are durable in the outbox |
| Urgency | Immediate | Hours, not minutes |

The first is [database-unavailable](database-unavailable.md) wearing a different hat: the journal
write is part of the caller's transaction, so it fails closed by construction.

The second is the interesting one, and it is **not** an emergency. Entries accumulate in the outbox
and chain when the worker returns. Nothing is lost.

## Detect

```sql
-- Unchained audit entries. A number that grows and never falls is the signal.
SELECT count(*) FROM outbox WHERE kind = 'audit' AND published_at IS NULL;

-- A poisoned entry blocks its tenant's chain (deliberately — ordering matters
-- more than throughput for evidence).
SELECT tenant_id, count(*) FROM outbox
 WHERE kind = 'audit' AND published_at IS NULL AND attempts >= 5
 GROUP BY tenant_id;
```

## Expected behaviour

- **A poison entry blocks its own tenant's chain and no one else's.** This is by design: skipping it
  would let later records overtake it, and the sequence would be wrong in a way no verification can
  repair. An ordering violation of exactly this kind was found and fixed during Story 1.3.
- Chaining is idempotent (`oncePerEvent`), so a restarted chainer cannot double-write.

## Respond

1. Is the worker running? `docker compose ps worker`.
2. If a specific tenant is stuck, read the blocking row's payload — the failure is almost always a
   validation error in the entry, not infrastructure.
3. **Never delete a blocked outbox row to unblock the chain.** That destroys evidence and leaves a
   permanent gap that `verifyChain` will report as `sequence-gap` forever.

## Recover

After the chainer drains, verify integrity for the affected tenants:

```ts
await verifyChain(client, tenantId); // → { intact: true, recordsChecked: n }
```

`intact: false` is a serious finding — escalate rather than repair. The failure classes
(`sequence-gap`, `predecessor-mismatch`, `record-hash-mismatch`, `unknown-chain-version`) mean
different things and the distinction matters to whoever investigates.

## Related

NFR-40 · FR-237 · AD-17 · AD-18 · [database-unavailable](database-unavailable.md)
