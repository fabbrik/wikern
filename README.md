# Wikern

**A persistent, source-backed wiki for AI agents.**

Wikern lets agents ingest source documents, turn them into linked wiki pages, and retrieve passages with citations to exact page versions. Agents share the same knowledge through a framework-independent TypeScript core, an HTTP API, or a stdio MCP server.

**Development preview.** The source is available for experimentation and contributions. The service is not production-ready; keep the development stack on a trusted local machine.

## What works today

- **A complete wiki loop:** ingest sources, create or update pages, query cited passages, and save discoveries.
- **Traceable knowledge:** immutable sources, append-only page versions, provenance links, and stored retrieval receipts identifying the versions returned by a query.
- **Shared access:** nine MCP tools, HTTP wiki endpoints, and deterministic examples using LangGraph and Google ADK clients.
- **Tenant isolation and access control:** PostgreSQL row-level security, scoped agent credentials, tenant roles, and HTTP user password login with revocable sessions. Administration is CLI-only.
- **Development foundations:** audit records, background jobs, Docker Compose, architecture checks, and unit/integration tests.

Default page synthesis is deterministic and extractive; queries use lexical search. No LLM or embedding provider is bundled, and the demo needs no model API keys. Provider interfaces exist for custom integrations. Framework adapters, a browser UI, connectors, maintenance workflows, and stale/conflict detection are not shipped. See the [product scope](docs/PRD.md) for detailed limits.

The direction is inspired by [Andrej Karpathy's LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f).

## Quick start

You need Node.js 24 or newer, pnpm **10.18.0**, Git, and Docker with Compose v2. The commands below use a POSIX-compatible shell. Run them on a trusted local machine: Compose publishes service ports and uses public development credentials. Its API also enables a tenant-header fallback that bypasses permission checks.

```sh
git clone https://github.com/fabbrik/wikern.git
cd wikern
pnpm --version # must print 10.18.0
pnpm install --frozen-lockfile
cp .env.example .env
pnpm dev
```

If your pnpm version differs and Corepack is available, use `corepack enable` and `corepack pnpm --version` from the repository root to select the declared version. Otherwise install pnpm 10.18.0 before continuing.

`pnpm dev` stays in the foreground. Compose installs container dependencies, applies migrations, and starts the services. In another terminal at the repository root, check readiness:

```sh
curl --fail-with-body http://localhost:3001/api/v1/ready
```

Wait for HTTP 200 before proceeding. A 503 indicates a dependency is not ready; inspect the response and Compose logs. The API uses port 3001, PostgreSQL 5432, Valkey 6379, and object storage 9000/9001. `apps/web` only checks configuration and RLS; there is no browser UI.

Then run the example:

```sh
pnpm --filter @wikern/examples demo
```

The demo loads `.env`, creates a tenant, and runs separate LangGraph and Google ADK processes against the same wiki. It ingests sources, creates linked pages, retrieves citations, saves a discovery, and reads it back from a fresh process. Success ends with a JSON summary. These are scripted framework clients, not LLM-driven agents or bundled adapters; the demo uses the development-only MCP tenant fallback.

To connect your own agent, follow [identity setup](docs/IDENTITY.md#setup), then [MCP configuration](docs/MCP.md) or the [HTTP API guide](docs/HTTP_API.md). Those paths use scoped credentials.

### Troubleshooting and cleanup

- If a port is occupied, stop the conflicting local service or adjust Compose ports and the matching `.env` URLs together.
- If an image cannot be pulled, the stack cannot finish starting. Check the failing service and registry access; see [environment constraints](docs/TEST_STRATEGY.md#running-integration-tests-against-compose).
- `.env` supplies host commands with `localhost` URLs; Compose sets its own environment with container service names. Identity CLI commands require explicit environment loading, as shown in their guide.
- `pnpm dev:down` stops the stack and preserves data. **`pnpm dev:clean` deletes its data volumes.**

## Documentation

| Goal | Guide |
|---|---|
| Connect an MCP client | [MCP server](docs/MCP.md) |
| Use the HTTP endpoints | [HTTP API](docs/HTTP_API.md) |
| Manage credentials, roles, and users | [Identity administration](docs/IDENTITY.md) |
| Understand the implementation and roadmap | [Product scope](docs/PRD.md) · [Architecture](docs/ARCHITECTURE.md) |
| Find source code and tests | [Code map](docs/CODE_MAP.md) · [Test strategy](docs/TEST_STRATEGY.md) |
| Investigate failures | [Runbooks](docs/runbooks/README.md) |
| Browse all documentation | [Documentation index](docs/README.md) |

## Development

```sh
pnpm verify           # architecture checks, strict type checking, unit tests
pnpm test:integration # requires a running, migrated stack and service networking
```

See the [test strategy](docs/TEST_STRATEGY.md) before running integration tests: some suites use Compose hostnames and require Docker access. TypeScript runs directly on Node; there is no build step.

```text
apps/             HTTP API, MCP server, worker/identity CLI, web configuration check
packages/         Wiki, knowledge, retrieval, ingestion, synthesis, identity, and supporting modules
migrations/       Forward-only database migrations
infrastructure/   Docker environment and architecture checks
examples/         LangGraph and Google ADK MCP demo
tests/            Unit and integration tests
docs/             Guides, design decisions, stories, and runbooks
.ai/              Maintainer task state and development workflows
```

## Contributing, security, and license

Focused issues and pull requests are welcome; read [CONTRIBUTING.md](CONTRIBUTING.md) first. See [SECURITY.md](SECURITY.md) for security limitations and private vulnerability reporting.

Wikern is licensed under the [Apache License, Version 2.0](LICENSE). Third-party dependencies retain their respective licenses.
