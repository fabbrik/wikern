# HTTP API

[Documentation index](README.md) · [Identity administration](IDENTITY.md)

Complete the [local quick start](../README.md#quick-start) and [issue a credential](IDENTITY.md#setup) before using authenticated routes. The local base URL is `http://localhost:3001/api/v1`; all paths in the tables below are relative to `/api/v1`. The generated contract is available at `GET /api/v1/openapi.json`.

## Wiki endpoints

The Fastify API exposes the same loop at `POST /api/v1/wiki/...`:

| Endpoint | Body | Result |
|---|---|---|
| `/wiki/sources` | `{ title, content, contentType?, uri? }` | Source metadata (`created` distinguishes new vs. deduplicated content) |
| `/wiki/sources/:sourceId/update` | `{ slug? }` | Versioned page, provenance link summary, and synthesizer name |
| `/wiki/query` | `{ query, limit? }` | Version-pinned citations and a persisted `receiptId` |
| `/wiki/discoveries` | `{ slug, title, body, expectedVersionId? }` | Versioned page result |

Read/list parity with the MCP read helpers:

| Endpoint | Result |
|---|---|
| `GET /wiki/pages?limit=` | Current page summaries, most recently updated first |
| `GET /wiki/pages/:slug` | Current page with contributing source summaries, outbound links, and backlinks |
| `GET /wiki/pages/:slug/history?limit=` | Version history newest first, without bodies |
| `GET /wiki/pages/:slug/reachable?depth=` | Pages reachable via current-version links up to depth 0–5 (default 2) |
| `GET /wiki/versions/:versionId` | One exact immutable page version |
| `GET /wiki/sources?limit=` | Source summaries without content bodies, newest first |
| `GET /wiki/receipts/:receiptId` | A stored retrieval receipt with its ordered hits |

The four loop endpoints require an `Idempotency-Key` header; reads are naturally idempotent and do not. Every route validates input through the endpoint contract (also published at `GET /api/v1/openapi.json`). Replays return the original status/body; reuse with different content returns `409 idempotency_key_reuse`. Errors use `{ code, correlationId, retryable }`, with missing or other-tenant resources returning the same padded `404 not_found`.

Authentication endpoints:

| Endpoint | Body | Result |
|---|---|---|
| `POST /auth/login` | `{ tenantId, email, password }` | `{ token, expiresAt, user: { id, name, email } }`; public, IP-keyed auth rate limit (10/min), no idempotency key or replay storage |
| `POST /auth/logout` | none | `204`; requires a user session, revokes only that session; agent credentials get `403 forbidden` |

## Authentication and authorization

Non-public endpoints require `Authorization: Bearer <token>`. HTTP accepts agent credentials (`wikern_v1_...`) and user sessions (`wikern_usr_v1_...`); both tokens identify their tenant, so no tenant header is needed.

Each protected endpoint declares an action such as `wiki.page.read` or `organization.read`. The [identity guide](IDENTITY.md#permission-rules) explains how credential scopes and roles combine. Empty or insufficient permissions return `403 forbidden`. Scopes support exact actions, namespace wildcards (`wiki.*`, `wiki.page.*`), and global `*`.

Permissions are resolved on every request without a cache. Credential revocation, role changes, session expiry/revocation, and password changes take effect on subsequent requests. The tenant authorization epoch advances transactionally on permission mutations; session creation/revocation does not advance it.

For local development only, `ALLOW_HEADER_TENANT=true` enables the `x-wikern-tenant-id` fallback and bypasses permission checks. Production configuration refuses that flag. The Compose API enables it, so authenticated examples are not a demonstration of production deployment security.

## First request

For a first read, export your issued token as `WIKERN_AGENT_TOKEN`, then run:

```sh
curl --fail-with-body http://localhost:3001/api/v1/wiki/pages \
  -H "Authorization: Bearer $WIKERN_AGENT_TOKEN"
```

A newly seeded tenant returns `{"pages":[]}`. The demo creates a separate tenant by default; to populate your credential's tenant, use `pnpm --filter @wikern/examples demo -- --tenant <tenant-uuid>` with that tenant's actual UUID, or follow the HTTP walkthrough below.

## Ingest, update, and query

Use the `wiki.*` credential from the identity setup. These commands use synthetic content and write to its tenant. First, choose a unique prefix for this walkthrough's idempotency keys:

```sh
WIKERN_DEMO_RUN=$(node -e 'console.log(crypto.randomUUID())')
curl --fail-with-body http://localhost:3001/api/v1/wiki/sources \
  -H "Authorization: Bearer $WIKERN_AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $WIKERN_DEMO_RUN-ingest" \
  --data '{"title":"Release checklist","content":"Before a release, run the tests and review the changelog."}'
```

Copy `source.id` from the response into the quoted placeholder below. Ingestion preserves the source; applying it creates the wiki page:

```sh
WIKERN_SOURCE_ID='replace-with-source-id'
curl --fail-with-body "http://localhost:3001/api/v1/wiki/sources/$WIKERN_SOURCE_ID/update" \
  -H "Authorization: Bearer $WIKERN_AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $WIKERN_DEMO_RUN-update" \
  --data '{"slug":"release-checklist"}'
```

Query the page:

```sh
curl --fail-with-body http://localhost:3001/api/v1/wiki/query \
  -H "Authorization: Bearer $WIKERN_AGENT_TOKEN" \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $WIKERN_DEMO_RUN-query" \
  --data '{"query":"release checklist","limit":5}'
```

The response includes `mode: "lexical"`, `citations` naming immutable `versionId` values, and a `receiptId`. Read the receipt at `GET /api/v1/wiki/receipts/:receiptId` or replay a cited version at `GET /api/v1/wiki/versions/:versionId`, using the same bearer header.

Keep each key unchanged when retrying the same request. Use a new key for a different operation or changed body; keys are scoped to the tenant, not to an endpoint. Reusing a query key replays the original result, even if wiki content has since changed.

Use the generated OpenAPI document for complete request and response schemas, including organization endpoints.
