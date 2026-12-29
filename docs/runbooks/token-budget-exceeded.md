# Token budget exceeded

**§9.8 mode 10 · NOT reachable today — Epic 6 · Specification of intended behaviour**

The assembled context exceeds the model's window or the tenant's configured budget.

## Expected behaviour when built

- Reduce by **documented, deterministic** policy — drop the lowest-ranked chunks, in a recorded order.
  Non-deterministic truncation makes retrieval unreproducible, and reproducibility is the product.
- The retrieval decision records what was dropped and why. That record is the evidence UJ-4's auditor
  reads eleven months later; "the context was truncated" without a reason is not an answer.
- Never silently truncate mid-chunk: a half-chunk produces a citation that does not resolve (NFR-26).
- Token allocation is a named hard accessibility surface (NFR-44) — the display of what was dropped
  needs explicit design, not a tooltip.

## Related
NFR-26 · NFR-47 (context efficiency) · NFR-44 · FR-230
