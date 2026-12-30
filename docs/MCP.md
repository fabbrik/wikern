# MCP server

[Documentation index](README.md) · [HTTP API](HTTP_API.md)

Complete the [local quick start](../README.md#quick-start) first. For an authenticated client, [seed a tenant and issue a credential](IDENTITY.md#setup).

Run the MCP server with the same environment as the API plus a scoped agent credential. The server refuses to start when `WORKER_DATABASE_URL` is set, so use the launcher, which loads `.env` and removes that worker-only credential before starting:

```sh
# First export WIKERN_AGENT_TOKEN with the token returned by identity:issue.
sh apps/mcp/with-env.sh
```

The credential supplies the tenant, agent identity, and scopes. Invalid, expired, or revoked credentials prevent startup. Each tool call re-authenticates and resolves effective permissions; denied actions return a `forbidden` tool error. Revocation or expiry makes subsequent calls fail authentication, while role changes affect authorization on the next call.

| Tool | Required action |
|---|---|
| `ingest_source` | `wiki.source.ingest` |
| `update_wiki` | `wiki.source.apply` |
| `query_wiki` | `wiki.query` |
| `save_discovery` | `wiki.discovery.save` |
| `read_page` | `wiki.page.read` |
| `read_version` | `wiki.version.read` |
| `list_pages` | `wiki.page.list` |
| `list_sources` | `wiki.source.list` |
| `read_receipt` | `wiki.receipt.read` |

For local development/tests only, the gated `--tenant <uuid>` (and optional `--agent-id <uuid>`) stand-in remains available when `ALLOW_HEADER_TENANT=true`; production configuration refuses that flag. It cannot be combined with `WIKERN_AGENT_TOKEN`.

This is a stdio server: stdout carries newline-delimited JSON-RPC 2.0 messages, diagnostics go to stderr. It implements `initialize`, `ping`, `tools/list`, and `tools/call` over MCP protocol versions `2025-06-18` (default), `2025-03-26`, and `2024-11-05`. Example client configuration (replace the absolute path and token; keep credentials out of version control):

```json
{
  "mcpServers": {
    "wikern": {
      "command": "sh",
      "args": ["/absolute/path/to/wikern/apps/mcp/with-env.sh"],
      "env": { "WIKERN_AGENT_TOKEN": "<token>" }
    }
  }
}
```

Typical loop:

1. `ingest_source` with a title and content → returns a `source.id`.
2. `update_wiki` with that source id → creates or appends an immutable page version, links matching `[[page-slug]]` references, and records provenance.
3. `query_wiki` with a question → returns cited passages (`versionId`, `slug`, body) and a `receiptId`.
4. `read_receipt` later → returns the exact ordered versions that query returned; `read_version` replays any one of them.
5. `save_discovery` → writes a reusable finding back as a versioned page (pass `expectedVersionId` when updating).

MCP calls are tenant-scoped through the same row-level-security transaction context as every other request path. Re-ingesting identical source material is idempotent per tenant, and re-applying an already-linked source to a page is a no-op.
