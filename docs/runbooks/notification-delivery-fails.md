# Notification delivery fails

**§9.8 mode 15 · NOT reachable today — Epic 8 · Specification of intended behaviour**

## Expected behaviour when built

- Retry with backoff, then dead-letter. NFR-13 permits operating without notifications, so this must
  never block the operation that triggered it.
- **An approval must not depend on its notification.** The approval is recorded and auditable
  regardless of whether the email arrived; the notification is a convenience layer over durable state.
- Webhook deliveries are signed and carry idempotency keys (NFR-43), so a retry is safe for the
  receiver and a replay is detectable.
- SSRF applies to webhook targets: the destination is customer-supplied (NFR-17).

## Related
NFR-13 · NFR-17 · NFR-43 · NFR-38
