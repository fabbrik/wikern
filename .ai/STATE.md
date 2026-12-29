# Project State

## Snapshot

- **Repo:** `/Volumes/AI/dev/wikern`, branch `main`.
- **Last committed baseline:** `4ba7d64 Add source-backed wiki loop, stdio MCP server, and cross-framework demo`.
- **Framework installation:** completed in working tree (docs/AGENTS/opencode config only); not committed or pushed by this task.
- **Current capabilities:** wiki loop + stdio MCP server + deterministic source provenance/retrieval receipts + examples (LangGraph/Google ADK); preview limits unchanged (no bundled LLM/embedding provider, incomplete auth, web is config check only).

## Decisions made (2026-12-29 framework install)

- Reuse existing `AGENTS.md`/README/CONTRIBUTING/SECURITY/runbooks/skill; add concise on-demand docs under `docs/` and task state under `.ai/`, not duplicate documentation.
- OpenCode config: preserve existing permissions/instructions; add verified schema-supported `model` (free DeepSeek default), `agents.title`/`summary` free model overrides, `compaction.auto: true`, `tool_output` truncation (400 lines/20000 bytes). No deprecated properties, extra agents, MCP servers, or automatic provider switching.
- Model routing uses only IDs verified via `opencode models` on OpenCode v2.5.1; manual switch per tier.
- No application code, migrations, dependencies, or runtime behavior changed.

## Validation

- `opencode debug config` loaded repo config after `opencode reload`; `opencode debug agents` listed built-in agents; config top-level keys checked against fetched `https://opencode.ai/config.json` schema.
- `pnpm verify` passed after framework files: architecture check, typecheck, 215 unit tests passed (0 fail).
- No application/schema changes; integration suites not required for docs-only/config framework install (not run).

## Remaining work / known gaps

- Standalone full PRD and historical standalone ADRs were absent from snapshot; docs summarize repository evidence and flag that limitation.
- OpenCode config changes should be reviewed by user; commit/push not performed.
- Existing product gaps remain as documented in README/docs/PRD (auth, LLM synthesis, embeddings, UI, framework adapters, maintenance workflows).

## Blockers

- None for framework installation.

## Next action

For the next task: update `.ai/CURRENT_TASK.md`, choose a workflow track, load only relevant context, run targeted validation then `pnpm verify` (and integration when DB behavior changes), and append a concise result to `STATE.md`/`METRICS.md`.
