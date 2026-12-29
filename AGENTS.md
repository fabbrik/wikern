<!-- Verified 2026-12-29 against 62869d7. -->

# Wikern

Wikern is an early-stage TypeScript/Node knowledge engine for a persistent, source-backed wiki used by AI agents. The repository uses pnpm, PostgreSQL, Valkey, Docker Compose, and a modular package structure.

## Policy

- Treat the repository as a development preview; do not describe planned framework adapters, authentication, or UI behavior as implemented, and keep MCP capabilities limited to what `apps/mcp` actually exposes.
- Never commit `.env` files, credentials, customer documents, or personal data; use `.env.example` as the configuration reference.
- Preserve tenant isolation, append-only page history, source provenance, and package boundaries.
- Do not weaken or remove tests to make verification pass.
- Do not push branches or publish releases without explicit user approval.

## Where things are

- Contribution rules and change scope: `CONTRIBUTING.md`.
- Security boundaries and vulnerability reporting: `SECURITY.md`.
- Local environment variables: `.env.example`.
- API and worker entry points: `apps/`.
- Domain modules and public package boundaries: `packages/`.
- Database schema changes: `migrations/`.
- Docker development environment: `infrastructure/docker/`.
- Operational limitations and runbooks: `docs/runbooks/`.
- OpenCode project configuration: `opencode.jsonc` and `.opencode/`.

## Running and verifying

- Use Node.js 24 or newer and pnpm 10.18.0.
- Use `pnpm install --frozen-lockfile` for reproducible dependencies.
- Run `pnpm verify` before handing off code; it runs architecture checks, type checking, and unit tests.
- Run `pnpm test:integration` only with the Docker Compose stack running.
- Use `pnpm dev` for the local stack; it includes PostgreSQL, Valkey, object storage, migrations, API, worker, and web configuration checks.
- Do not expose the development Compose stack to the internet; its credentials are intentionally development-only.

## Conventions that differ from defaults

- Each package exposes only `src/index.ts`; keep implementation under `src/internal/`.
- Read `process.env` only through `packages/shared/src/config.ts`.
- Database tenant isolation is enforced through RLS and transaction-scoped tenant context; do not duplicate or bypass that boundary in application code.
- Prefer provider interfaces for model and embedding integrations so the core remains framework and provider independent.

## Known pitfalls

- The web package currently validates configuration and RLS; it is not yet a browser UI.
- Wiki synthesis defaults to the deterministic extractive synthesizer; the LLM-backed synthesizer seam exists, but no model provider is bundled.
- Embeddings currently have an interface but no bundled production provider.
- `apps/mcp` is a stdio MCP tools server over the wiki loop; framework-specific adapters and integrations are planned and must be identified as such.
- Local development currently permits a caller-supplied tenant header; it is unsafe for public deployment.
