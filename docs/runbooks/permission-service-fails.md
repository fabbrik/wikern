# Permission service fails

**§9.8 mode 13 · NOT reachable today — the separate Permission Service arrives in Epic 3 (AD-4)**

**Specification of intended behaviour, not operational guidance.**

**Current partial state (ADR 0003/STORY-0008, ADR 0004/STORY-0009):** action-level authorization is
resolved in-process inside each HTTP/MCP tenant transaction from tenant roles, role scopes,
assignments, credential scopes, or a user session's role union (no built-in roles, no caching). A
lookup failure throws and denies access (HTTP 500 `internal_error` / MCP `internal_error`), which
fails closed but is not a separate service with its own readiness dependency or fault-injection seam.
Admin-provisioned local password login and opaque HTTP user sessions now exist; per-resource
filtering, OIDC/SSO, and the observability described below are still absent.

## The rule that makes this different from every other dependency

NFR-39: **permission-service failure fails CLOSED.** NFR-13 lists what the platform may operate
without — reranking, graph, assistant, analytics — and then says it **may not** operate without the
permission service. It is the only non-degradable dependency in the design.

This is the exact opposite of the rate limiter, which fails open on purpose: a limiter that fails
closed converts a cache outage into a total outage. For authorization the calculus inverts —
answering without knowing whether the caller is allowed is worse than not answering.

## Expected behaviour when built

- Requests requiring authorization return an error. They do **not** fall back to cached decisions,
  and they do **not** default-allow.
- FR-212 still applies: the failure must be indistinguishable from an absent resource. A distinct
  "permission service down" response tells a prober which resources exist.
- Readiness must report the permission service as a dependency, so instances leave rotation.

## Testability note

This cannot be tested until **both** Epic 3 lands and the fault-injection seam (EN-1) exists — there
is currently no way to make a dependency fail on purpose. Scenario **A-10** in the test design covers
it and is blocked on both.

## Related

NFR-39 · NFR-13 · AD-4 · FR-212 · [permission-change-mid-flight](permission-change-mid-flight.md)
