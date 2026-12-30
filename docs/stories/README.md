# Stories

Story files make Track B/C work explicit and resumable without repeated exploration. Create one from `.ai/templates/STORY.md` when starting a feature or architecture/platform task; small Track A quick fixes may skip a story and record state in `.ai/STATE.md` only.

Naming: `STORY-<number>-<short-slug>.md` (for example `STORY-0001-add-connector.md`).

Keep acceptance criteria, scope, affected modules/files, validation commands, and definition of done current. Link material decisions to ADRs in `docs/adr/`. Do not copy large source excerpts or duplicate README/architecture documentation here.

Active task summary lives in `.ai/CURRENT_TASK.md`; durable state/handoff lives in `.ai/STATE.md`.

## Stories

- [STORY-0001 — Expose the framework-neutral wiki loop over HTTP](STORY-0001-http-wiki-api.md)
- [STORY-0002 — Expose wiki read/list helpers over HTTP](STORY-0002-http-wiki-reads.md)
- [STORY-0003 — Harden idempotency-key execution against concurrent duplicates](STORY-0003-idempotency-hardening.md)
- [STORY-0004 — Expose page history and graph traversal over HTTP](STORY-0004-http-history-traversal.md)
- [STORY-0005 — Authenticate API requests with tenant-bound agent credentials](STORY-0005-agent-bearer-auth.md)
- [STORY-0006 — Enforce endpoint authorization with credential scopes](STORY-0006-scoped-authorization.md)
- [STORY-0007 — Authenticate the MCP server with agent credentials and tool scopes](STORY-0007-mcp-credential-auth.md)
- [STORY-0008 — Implement users, roles, and effective permission sets](STORY-0008-users-roles-effective-permissions.md)
- [STORY-0009 — User password authentication and tenant-scoped sessions](STORY-0009-user-authentication-sessions.md) *(Completed — ADR 0004 implemented; HTTP local password login/sessions, MCP remains agent-only)*
- [STORY-0010 — Complete local identity administration lifecycle](STORY-0010-identity-administration-lifecycle.md) *(Completed — CLI role scope updates, unassignment, and role/user listing within ADR 0003)*
- [STORY-0011 — Identity inspection and admin session revocation CLI](STORY-0011-identity-inspection-session-administration.md) *(Completed — metadata-only agent/credential/session listing and admin revoke-all-sessions CLI within ADR 0002/0004)*
- [STORY-0012 — Role assignment inspection CLI](STORY-0012-role-assignment-inspection.md) *(Completed — read-only tenant role assignment listing with role names within ADR 0003)*
- [STORY-0013 — Credential rotation CLI](STORY-0013-credential-rotation-cli.md) *(Completed — atomic tenant-scoped credential replacement/revocation via identity package and worker CLI within ADR 0002)*
- [STORY-0014 — Role deletion CLI](STORY-0014-role-deletion-cli.md) *(Completed — guarded tenant-scoped role deletion after explicit unassignment via identity package and worker CLI within ADR 0003)*
