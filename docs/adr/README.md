# Architectural Decision Records

This directory stores standalone ADRs for decisions that affect architecture, security boundaries, data model, or development process. Use `.ai/templates/ADR.md` and link the ADR from the relevant story/CODE_MAP entry.

## Files

- [0001 — Adopt lightweight BMAD Lean development framework](0001-bmad-lean-framework.md)
- [0002 — Authenticate request principals with tenant-bound hashed credentials](0002-authentication-principal-model.md) *(Accepted — stages 1–3 implemented in STORY-0005/0006/0007; effective permission sets added by ADR 0003; HTTP user password login/sessions added by ADR 0004/STORY-0009; CLI agent/credential inspection added by STORY-0011; CLI credential rotation added by STORY-0013; admin HTTP API/UI, OIDC/SSO, and per-resource ACLs remain planned)*
- [0003 — Users, roles, and effective permission sets for action authorization](0003-users-roles-effective-permissions.md) *(Accepted — implemented in STORY-0008; HTTP user login/sessions added by ADR 0004/STORY-0009; identity inspection/session admin CLI added by STORY-0011; role assignment listing added by STORY-0012; guarded role deletion CLI added by STORY-0014; OIDC/SSO, role admin API/UI, per-resource ACLs, and permission caching remain planned)*
- [0004 — Tenant-scoped user password authentication and opaque sessions](0004-user-authentication-sessions.md) *(Accepted and implemented in STORY-0009; local CLI session inspection/revoke-all added by STORY-0011; OIDC/SSO, password reset/MFA, browser cookies/UI, MCP user sessions, admin HTTP API/UI, and per-resource ACLs remain planned)*

## Existing architecture decisions referenced in code

No standalone ADR files existed in this snapshot before 0001. The following identifiers are cited in source comments, tests, and runbooks and are recorded in `docs/ARCHITECTURE.md` from repository evidence:

- **AD-5:** RLS tenant isolation and parameterized tenant context.
- **AD-6:** separate RLS-respecting request-path and RLS-bypassing worker database credentials.
- **AD-9:** single-writer domain module ownership.
- **AD-10:** one-way allowed package write-dependency graph, no cycles.

When changing any of these boundaries, create a new numbered ADR rather than editing history silently.
