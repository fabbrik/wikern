# Empty retrieval

**§9.8 mode 11 · Reachable today for ordinary no-match queries; permission-filtered retrieval remains planned (Epic 6).**

## Current behavior

The wiki query returns an empty `citations` array when lexical search finds no matching pages. HTTP and MCP queries still persist a retrieval receipt with no hits. Check that the source has been applied to a page, that the caller is querying the intended tenant, and that the query matches its content. Empty results are not an infrastructure error and should not trigger automatic retries.

Per-resource permission filtering and the internal reason categories below are not implemented. Current permissions authorize the query action across the tenant; they do not filter individual result pages.

Nothing matched — or nothing the caller is permitted to see matched.

## The distinction that matters most in this document

Those two cases must be **indistinguishable to the caller** (FR-212) and **clearly distinguished in
the logs**. An answer that says "no results you can access" tells a prober that results exist. The
existing not-found timing floor in `server.ts` does not implement this distinction for retrieval.
Future permission-filtered retrieval must implement and test its own timing behavior.

## Expected behaviour when built

- Return a genuinely empty result with the standard shape, in the same timing envelope as a
  permitted-but-empty result.
- Record the reason internally: no match / all matches filtered by permission / no strategy available.
- An empty retrieval is **not** an error. It must not be retried automatically, and it must not
  degrade to an unfiltered search.

## Related
FR-212 · NFR-39 · [search-unavailable](search-unavailable.md)
