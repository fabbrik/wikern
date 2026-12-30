# Code Map

Navigational index, not exhaustive API documentation. Update affected rows when structure moves; do not enumerate every class/method.

## Applications (`apps/`)

| Module | Location / entry | Responsibility | Key public/internal interfaces | Depends on | Tests |
|---|---|---|---|---|---|
| API | `apps/api/src/main.ts`, `server.ts`, `contract.ts`, `idempotency.ts`, `auth.ts`; `routes/{auth,organizations,wiki}.ts` | Fastify HTTP surface; health/readiness/metrics; organizations + wiki loop/read/list routes; login/logout; request contract (params/querystring/body), rate limits (including IP-keyed `auth` bucket), shared transaction-scoped idempotency, agent bearer + user-session authentication and effective-permission authorization in contract preHandler | `buildServer`, `defineEndpoint`/`registerEndpoint`; `runIdempotent`; `authorizeContractRequest`/`requirePrincipal`; wiki HTTP endpoints under `/api/v1/wiki/` (POST loop, GET pages/history/traversal/versions/sources/receipts); `POST /api/v1/auth/{login,logout}`; controls/security headers | `wiki`, `ingestion`, `identity`, `retrieval`, `knowledge`, `agent-platform`, `governance`, `billing` (+ `shared`) | `tests/integration/{api-contract,auth,health,rate-limit,retention,roles,tenant-isolation,usage,user-auth,wiki-api}.test.ts`; unit `wiki-api.test.ts`, `user-auth.test.ts`, `identity-credentials.test.ts`, route/control checks |
| MCP | `apps/mcp/src/main.ts`, `auth.ts`, `protocol.ts`, `tools.ts`, `operations.ts`; `with-env.sh` | Dependency-free stdio JSON-RPC MCP tools server over wiki loop + read helpers; `WIKERN_AGENT_TOKEN` bearer auth with per-tool effective-permission checks re-resolved per call; dev-only gated `--tenant`/`--agent-id`; refuses worker credential; agent-credential-only (no user sessions) | `createMcpServer`/`runStdioServer`; tool schemas/validation; `resolveMcpAuth`/`createToolAuthorizer`/`createAuthorizedOperations`; tool action map in `auth.ts`; SQL operations in `operations.ts` | `wiki`, `ingestion`, `knowledge`, `retrieval`, `identity` (+ `shared`) | `tests/unit/{mcp-protocol,mcp-auth}.test.ts`; `tests/integration/{wiki-loop,mcp-official-client,mcp-auth}.test.ts` |
| Worker | `apps/worker/src/main.ts`, `identity-cli.ts` | Background jobs/outbox dispatcher, audit chaining, idempotency expiry, storage metering; agent/credential/role/user/password/session administration CLI; only process allowed `WORKER_DATABASE_URL` | composition root registers audit consumers; `pnpm identity:issue`/`identity:revoke`/`identity:credential:rotate`/`identity:role:create`/`identity:role:assign`/`identity:role:set-scopes`/`identity:role:unassign`/`identity:role:list`/`identity:role:delete`/`identity:role:assignment:list`/`identity:user:create` (optional `--email` + `--password-stdin`)/`identity:user:set-password` (`--password-stdin`)/`identity:user:list`/`identity:agent:list`/`identity:credential:list`/`identity:user:session:list`/`identity:user:session:revoke` | `ingestion`, `identity`, `index`, `audit`, `notification`, `billing` (+ `shared`) | `tests/integration/{auth,audit-ledger,outbox,roles,usage,user-auth,retention}.test.ts` |
| Web | `apps/web/src/main.ts` | Configuration + RLS validation only; not yet a browser UI | startup check using `loadConfig('web')` + `assertCannotBypassRls` | `shared` | `tests/integration/local-environment.test.ts`; unit config tests |

## Domain packages (`packages/`)

All packages export only `src/index.ts`; implementation is under `src/internal/`. Allowed edges are enforced in `infrastructure/ci/check-architecture.ts`.

| Package | Responsibility | Public interface highlights | Allowed domain deps | Notes / tests |
|---|---|---|---|---|
| `@wikern/shared` | Cross-cutting config, errors, UUIDs, events/outbox, metrics, trace, SSRF/secrets helpers; no domain package deps | `loadConfig`, `withTenant` (via shared tenant module), `assertCannotBypassRls`, `newId`, `audit` | none | Only place `process.env` may be read (`src/config.ts`); unit `tenant.test.ts`, `config*.test.ts`, `events.test.ts`, `ssrf.test.ts`, `secrets.test.ts`, `observability.test.ts` |
| `@wikern/audit` | Sole writer of audit events/chain/outbox/retention; leaf package | `dispatchOnce`, `chainOnce`, `verifyChain`, canonicalization/hash helpers, retention helpers | none (`shared` only) | `tests/integration/audit-ledger.test.ts`, `outbox.test.ts`, `retention.test.ts`; unit `canonical.test.ts`, `retention-floor.test.ts` |
| `@wikern/billing` | Usage metering/storage measurement; leaf package | `measureStorage`, `recordUsage`, `usageForPeriod`, `meterStorageOnce` | none (`shared` only) | `tests/integration/usage.test.ts` |
| `@wikern/knowledge` | Sole writer of page/version/current/link; immutable page versions | `createPage`, `editPage`, `readPage`, `readVersion`, `pageHistory`, `listPages`, link/backlink APIs via internal modules | `audit` | Migrations `0010_pages.sql`; page/version tests in `wiki-loop` integration + unit; links in `src/internal/links.ts` |
| `@wikern/retrieval` | Search/index/embeddings + retrieval receipts; never imports knowledge | `search`, `embedPending`, `Embedder`, `recordReceipt`, `readReceipt` | `audit` | Migrations `0011_search.sql`, `0012_sources_and_receipts.sql`; unit `hybrid-search.test.ts`; integration `wiki-loop` |
| `@wikern/agent-platform` | Synthesis seam + agent policy entities; provider independent | `WikiSynthesizer`, `extractiveSynthesizer`, `slugify`, `extractWikiLinks` | `identity` | Deterministic default offline; unit `synthesis.test.ts` |
| `@wikern/ingestion` | Sole writer of `source`/`source_page`; immutable raw sources + provenance | `ingestSource`, `readSource`, `listSources`, `linkSourceToVersion`, `sourceAppliedToPage`, `sourcesForPage` | `knowledge` | Migration `0012`; integration `wiki-loop.test.ts` |
| `@wikern/wiki` | Framework-neutral orchestrator (owns no tables): ingest → update → query → save | `ingestWikiSource`, `updateWikiFromSource`, `queryWiki`, `saveDiscovery`, `DEFAULT_AGENT_ID`, `WikiActor`/`WikiActorInput` (human vs agent attribution) | `agent-platform`, `ingestion`, `knowledge`, `retrieval` | Unit `synthesis.test.ts` + integration `wiki-loop.test.ts`, `user-auth.test.ts`; single UnitOfWork per loop operation |
| `@wikern/governance` | Sole writer for review/approval/conflict/freshness/attestation entities | `MODULE_NAME` placeholder today | `knowledge`, `audit` | Placeholder boundary; behavior planned |
| `@wikern/identity` | Sole writer for users/agents/credentials/roles/role scopes/assignments/passwords/sessions/authorization epoch/permissions | `createAgent`, `listAgents`, `issueCredential`, `listCredentials`, `authenticateCredential`, `revokeCredential`, `rotateCredential` (atomic replace for same agent), `CredentialNotActiveError`, `allowsAction`, token helpers; `createRole`, `listRoles`, `setRoleScopes` (returns normalized scopes), `deleteRole` (unassigned only; returns false when absent), `RoleInUseError`, `createUser` (optional email), `listUsers`, `assignRoleToAgent`, `assignRoleToUser`, `listRoleAssignments`, `removeRoleFromAgent`, `removeRoleFromUser`, `getAuthorizationEpoch`, `bumpAuthorizationEpoch`, `resolveEffectivePermissionSet`; `normalizeEmail`, `assertPasswordInput`, `setUserPassword`, `authenticateUserPassword`, `verifyUserPassword`, `hashUserPassword`, `createUserSession`, `authenticateUserSession`, `listUserSessions`, `revokeUserSession`, `revokeUserSessions`, session token helpers/constants, policy/error classes | `audit` | Migrations `0013`–`0016`; integration `auth.test.ts`, `roles.test.ts`, `user-auth.test.ts`; unit `identity-credentials.test.ts`, `identity-permissions.test.ts`, `user-auth.test.ts`; OIDC/SSO, password reset/MFA, role admin API/UI and per-resource ACLs remain planned |
| `@wikern/index` | Sole writer for chunk/embedding/search-index records | `MODULE_NAME` placeholder today | `audit` | Placeholder boundary; behavior planned |
| `@wikern/notification` | Sole writer for notifications | `MODULE_NAME` placeholder today | `identity` | Placeholder boundary; behavior planned |

## Examples (`examples/`)

| File | Purpose |
|---|---|
| `examples/run-demo.ts` | Orchestrates three separate OS processes, each launching `apps/mcp` for one tenant |
| `examples/langgraph-agent.ts` | LangGraph + `@langchain/mcp-adapters` writer/verifier steps (deterministic, no LLM) |
| `examples/adk-agent.ts` | Google ADK `McpToolset` query/citation/save/receipt step (deterministic, no LLM) |
| `examples/shared.ts`, `seed-tenant.ts`, `with-env.sh` | Demo config plumbing, tenant seed helper, environment launcher (unsets `WORKER_DATABASE_URL`) |

Examples are demonstrations, not shipped framework adapters. Run: `pnpm --filter @wikern/examples demo`.

## Data, infrastructure, tests, docs

- **Migrations:** `migrations/0001_baseline.sql` through `0016_user_auth_sessions.sql`; rules in `migrations/README.md`; runner `migrations/run.ts` (`pnpm db:migrate`).
- **Compose/local:** `infrastructure/docker/docker-compose.yml`, `infrastructure/docker/Dockerfile`, `infrastructure/postgres/init/*` (extensions, roles). `pnpm dev` / `pnpm dev:down` / `pnpm dev:clean`.
- **CI:** `.github/workflows/ci.yml` runs `pnpm install --frozen-lockfile` + `pnpm verify` on Node 24.
- **Architecture check:** `infrastructure/ci/check-architecture.ts` — edges/cycles, config env isolation, route contract backstop, retention/tenant rules, RLS migration coverage. Tested by `tests/unit/architecture-check.test.ts`, `route-contract-check.test.ts`, `control-enforcement.test.ts`.
- **Unit tests:** `tests/unit/*.test.ts` (fast, no stack) — `pnpm test`.
- **Integration tests:** `tests/integration/*.test.ts` — require stack; `pnpm test:integration` or Compose network. See `docs/TEST_STRATEGY.md`.
- **Runbooks:** `docs/runbooks/README.md` indexes 18 failure modes; `tests/unit/runbooks.test.ts` asserts coverage/reachability/citation/index links.
- **Public usage guides:** `docs/README.md`, `docs/MCP.md`, `docs/HTTP_API.md`, `docs/IDENTITY.md`.
- **Lean framework context:** `docs/PRD.md`, `docs/PROJECT_CONTEXT.md`, `docs/ARCHITECTURE.md`, `docs/CONVENTIONS.md`, `docs/TEST_STRATEGY.md`, `docs/adr/`, `docs/stories/`, `.ai/`.
