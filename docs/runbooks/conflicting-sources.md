# Conflicting sources

**§9.8 mode 12 · NOT reachable today — Epic 6 · Specification of intended behaviour**

Two retrieved passages contradict each other — the failure mode that most directly threatens the
product's core claim, because both citations resolve correctly and the answer is still wrong.

## Expected behaviour when built

- Surface the conflict rather than silently picking a winner. Recency and authority are signals, not
  resolution.
- Both sources are cited with their provenance and versions, so a human can adjudicate.
- The retrieval decision records that a conflict was detected. An auditor asking "why did the agent
  say X" needs to see that Y was also present.
- This is a governance question wearing a technical costume: which source is authoritative is a
  decision the tenant owns, not one the retrieval layer should quietly make.

## Related
NFR-26 · FR-243 · [token-budget-exceeded](token-budget-exceeded.md)
