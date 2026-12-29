# Wikern

**A living wiki for any AI agent.**

Wikern is an early-stage knowledge engine for building, maintaining, and querying a persistent, source-backed wiki. Its intended integration surfaces are MCP and a framework-independent API, so agents built with Microsoft Agent Framework, Google ADK, LangChain, LangGraph, and other frameworks can share the same knowledge.

## The intended workflow

1. Ingest documents while preserving the original sources.
2. Use an LLM to synthesize wiki pages, connect concepts, and propose updates.
3. Query the wiki with citations back to supporting evidence.
4. Save useful discoveries as durable knowledge.
5. Detect stale claims, missing links, and conflicting sources.

This direction is inspired by [Andrej Karpathy's LLM Wiki pattern](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f).

## Current status

**Development preview, not a finished MCP server or a production-ready service.**

The source includes a TypeScript monorepo, a Fastify API foundation, PostgreSQL tenant isolation, append-only page versions, links and graph traversal, lexical/vector retrieval primitives, audit records, background jobs, and tests. Some packages are still placeholders. Embeddings have a provider interface but no bundled production provider. The web package validates configuration; it is not yet a browser UI.

The end-to-end LLM wiki maintenance loop, MCP server, and framework integrations are planned, not shipped. Authentication is incomplete: the local development stack permits a caller-supplied tenant header. Do not expose this stack publicly or use its example credentials in production.

The project was previously called `waiqi`. Internal `@waiqi/*` package names and database identifiers remain unchanged in this initial source publication to preserve compatibility.

## Local development

Prerequisites: Node.js 24 or newer, pnpm matching the `packageManager` field, and Docker with Compose v2.

```sh
git clone https://github.com/fabbrik/wikern.git
cd wikern
corepack enable
pnpm install --frozen-lockfile
pnpm dev
```

The Compose stack supplies development configuration and runs dependency installation and database migrations. It uses ports 3001 (API), 5432 (PostgreSQL), 6379 (Valkey), and 9000/9001 (object storage). The web service is currently a configuration check, not a listening UI.

| Command | Purpose |
|---|---|
| `pnpm verify` | Architecture checks, type checking, and unit tests |
| `pnpm test:integration` | Integration tests; requires the local stack |
| `pnpm db:migrate` | Apply migrations using host environment configuration |
| `pnpm dev:down` | Stop the local stack and preserve volumes |
| `pnpm dev:clean` | Stop the stack and delete its data volumes |

## Source layout

```text
apps/             API, worker, and web foundation
packages/         Knowledge, retrieval, identity, audit, and supporting modules
migrations/       Forward-only database migrations
infrastructure/   Docker environment and architecture checks
tests/            Unit and integration tests
docs/runbooks/    Operational notes, including planned subsystem limitations
```

This repository starts from a source snapshot. Local agent tooling, private planning artifacts, development caches, and the previous repository's history are excluded.

## Contributing and licensing

See [CONTRIBUTING.md](CONTRIBUTING.md). An open-source license has not yet been selected; public source visibility does not itself grant an open-source license. Until a license is added, this is a public development preview rather than a licensed open-source release.
