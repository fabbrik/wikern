# Test Strategy

Validation must be evidence-based: run the narrowest useful check while iterating, then the full required gate before handoff. Never weaken/remove tests or fabricate passing results.

## Validation layers and commands

| Layer | Command | What it proves | Environment |
|---|---|---|---|
| Architecture | `pnpm run check:architecture` | Allowed edges/cycles, config-only `process.env`, route contract backstop, retention/RLS migration rules | No services |
| Types | `pnpm run typecheck` | TypeScript strict correctness across apps/packages/examples/tests/migrations/infra | No services |
| Unit tests | `pnpm test` | Domain logic, protocol/parser tests, config validation, architecture-check self-tests, runbook coverage | No services/DB |
| Full gate | `pnpm verify` | Architecture + typecheck + unit tests | No services |
| Integration | `pnpm test:integration` | Real PostgreSQL/Valkey/API/MCP/worker behavior and RLS/audit/retention/usage loops | Docker Compose stack running and migrated |
| Targeted test | `node --test tests/unit/<file>.test.ts` or `node --test tests/integration/<file>.test.ts` | Fast feedback for one area | Depends on test |
| Demo smoke | `pnpm --filter @wikern/examples demo` | LangGraph + Google ADK clients share one wiki through `apps/mcp` | Local Postgres/Valkey + migrations, `.env` or exported vars |

## Test inventory

- **Unit (`tests/unit/`):** architecture check rules, canonical/audit hashing, config (`config`, `config-header-tenant`), content-by-reference, route/control enforcement, events, hybrid search, IDs, identity credential token/scope helpers and effective-permission policy semantics, user password hashing/normalization/validation and session token helpers plus login/logout contract/auth-bucket checks, MCP protocol and MCP auth/tool-scope mapping, observability, rate limits, retention floor, runbooks, secrets, SSRF, synthesis, tenant context, wiki API contract/validation (writes + reads).
- **Integration (`tests/integration/`):** API contract (including concurrent idempotency), bearer authentication/identity lifecycle/CLI provisioning/scoped authorization/atomic credential rotation (token replacement, scope/expiry/label update, epoch + audit, revoked/cross-tenant/invalid rejection, no secret leaks), user password authentication/session lifecycle/login-logout endpoints/uniform failures/IP-keyed rate limiting/role changes mid-session/expiry/revocation/password-change invalidation/cross-tenant isolation/RLS/CLI `--password-stdin`/human wiki attribution, role/user/assignment CRUD with epoch bump + audit + RLS isolation + HTTP role enforcement + CLI role scope updates/unassignment/listing, guarded idempotent role deletion (refuses assigned roles, cross-tenant no-op, audit-once, unassign-then-delete), and idempotent removal, CLI agent/credential/session metadata listing (no secrets, tenant-isolated), role assignment listing/removal visibility, and admin user-session revocation/invalidation/audit, MCP credential auth/tool scopes/role changes/revocation/gated dev fallback, audit ledger, health, local environment config, official MCP SDK client compatibility, outbox, rate limit, retention, tenant isolation, usage, wiki loop (DB + stdio MCP), HTTP wiki API loop/idempotency/tenant isolation, read/list parity, page history/traversal, plus framework demo scripts.
- **Examples (`examples/`):** real framework clients (`@langchain/mcp-adapters` + LangGraph, `@google/adk` `McpToolset`) drive the same stdio MCP server; scripted/no LLM credentials.

## Running integration tests against Compose

Integration tests resolve service hostnames such as `postgres` and `valkey`; run them with the Compose network available (for example via a Compose service container or with host mappings configured) and migrations applied. `pnpm dev` includes Postgres, Valkey, object storage, migrations, API, worker, and web config check. Do not expose the Compose stack to the internet.

Known environment constraints encountered in this repo:
- `tests/integration/local-environment.test.ts` needs the Docker CLI; the `node:24-alpine` container used for some test runs does not include Docker, so it can fail there for environmental reasons.
- Some full-stack runs may fail on unavailable container images (for example the MinIO client image) in restricted environments; record this as a blocker/environment limitation rather than changing application behavior or skipping required tests silently.
- Integration tests may use development credentials from `infrastructure/docker/docker-compose.yml`; never copy real credentials into tests or docs.

## What to run when

- **Docs/config/task-state only:** `pnpm verify` (also validate config with `opencode debug config`/`opencode debug agents` and `opencode reload` if `opencode.jsonc` changed); no app behavior change.
- **Localized package/unit change:** targeted unit test(s) → `pnpm verify`.
- **Database/migration/tenant/auth behavior:** targeted unit + relevant integration suite against Compose; run `pnpm verify`; confirm architecture check migration/RLS rules.
- **MCP/protocol change:** `tests/unit/mcp-protocol.test.ts`, `tests/unit/mcp-auth.test.ts`, `tests/integration/mcp-official-client.test.ts`, `tests/integration/wiki-loop.test.ts`, `tests/integration/mcp-auth.test.ts`; demo smoke if relevant.
- **Identity/roles/effective permissions:** `tests/unit/identity-permissions.test.ts`, `tests/unit/identity-credentials.test.ts`, `tests/unit/user-auth.test.ts`, `tests/unit/mcp-auth.test.ts`; Compose-network `tests/integration/roles.test.ts`, `tests/integration/auth.test.ts`, `tests/integration/user-auth.test.ts`, `tests/integration/mcp-auth.test.ts`; confirm migration/RLS checks via `pnpm verify`.
- **Documentation claims:** check `tests/unit/runbooks.test.ts` when touching `docs/runbooks/`.

## Failure escalation

1. Capture the relevant error with filtered output.
2. Identify likely root cause; inspect only directly related files/dependencies/assumptions.
3. Form a testable hypothesis; apply one minimal corrective change.
4. Validate with the targeted command; if still failing after two attempts on the same issue, stop, reassess, consider a stronger model per `.ai/MODEL_ROUTING.md`, or ask a human. Never disable tests, remove validation, or weaken security controls.

## Review checklist (independent review)

Evaluate against acceptance criteria and constraints: correctness, architectural/package compliance, tenant/security boundaries, concurrency/transaction scope, error handling, performance, maintainability/technical debt, test coverage, backward compatibility, and documentation honesty. Use git diff plus relevant context only; do not rescan the repo. Record findings by severity in `.ai/REVIEW.md`, separating confirmed defects from potential risks. Do not automatically implement unrelated suggestions.
