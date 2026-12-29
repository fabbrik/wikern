# Empty retrieval

**§9.8 mode 11 · NOT reachable today — Epic 6 · Specification of intended behaviour**

Nothing matched — or nothing the caller is permitted to see matched.

## The distinction that matters most in this document

Those two cases must be **indistinguishable to the caller** (FR-212) and **clearly distinguished in
the logs**. An answer that says "no results you can access" tells a prober that results exist. The
timing floor in `server.ts` exists for exactly this reason, and any retrieval path added later
inherits the obligation.

## Expected behaviour when built

- Return a genuinely empty result with the standard shape, in the same timing envelope as a
  permitted-but-empty result.
- Record the reason internally: no match / all matches filtered by permission / no strategy available.
- An empty retrieval is **not** an error. It must not be retried automatically, and it must not
  degrade to an unfiltered search.

## Related
FR-212 · NFR-39 · [search-unavailable](search-unavailable.md)
