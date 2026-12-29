# Vector index unavailable

**§9.8 mode 4 · NOT reachable today — Epic 5 · Specification of intended behaviour**

pgvector lives in the same Postgres instance as everything else, so a total loss is
[database-unavailable](database-unavailable.md). The distinct mode is the index being *present but
unusable*: a rebuild in progress, a corrupt index, or one dropped by a migration.

## Expected behaviour when built

- Fall back to lexical search with a recorded degradation signal, so the answer quality drop is
  attributable rather than mysterious.
- Never fall back to an unfiltered scan: that would ignore tenant scoping at the query layer and rely
  entirely on RLS as the last line. RLS should be the *last* line, not the only one.

## Related
AD-5 · [search-unavailable](search-unavailable.md) · [database-unavailable](database-unavailable.md)
