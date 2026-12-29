# Oversized document

**§9.8 mode 9 · NOT reachable today — Epic 4 · Specification of intended behaviour**

## Expected behaviour when built

- Reject at the boundary, before parsing (NFR-19: type-validated, size-limited, malware-scanned
  *before* parsing). A size check after parsing has already spent the memory it was meant to protect.
- The limit is enforced server-side. A client-side check is a usability feature, never a control.
- Reject with a clear, actionable message: this is one of the few failures where telling the user
  exactly what is wrong is both safe and useful.
- A single oversized upload must not exhaust memory for other tenants — stream, do not buffer.

## Related
NFR-19 · NFR-18 · [malformed-document](malformed-document.md)
