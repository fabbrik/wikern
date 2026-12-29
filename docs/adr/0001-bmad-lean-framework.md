# ADR 0001 — Adopt lightweight BMAD Lean development framework

- **Status:** Accepted
- **Date:** 2026-12-29
- **Deciders:** Repository maintainers (framework installation; no application behavior change)
- **Related:** `AGENTS.md`, `.ai/`, `docs/`

## Context

AI coding agents (OpenCode, Codex, Claude Code, Copilot, Gemini CLI, and others) need portable, token-efficient repository context and lightweight engineering workflows. The repository already had `AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`, README, runbooks, architecture checks, and an OpenCode skill. Repeated repository discovery and long sessions waste tokens and risk inconsistent decisions. We need persistent context, progressive loading, task state/handoff, model routing, token policy, review, and metrics without modifying application functionality or adding dependencies.

## Decision

1. Keep `AGENTS.md` as the concise cross-agent bootstrap entry point; put detailed context in `docs/` and task/workflow state in `.ai/`, loaded progressively (L0–L3).
2. Add repository-grounded `docs/PRD.md`, `docs/PROJECT_CONTEXT.md`, `docs/ARCHITECTURE.md`, `docs/CODE_MAP.md`, `docs/CONVENTIONS.md`, `docs/TEST_STRATEGY.md`, `docs/adr/`, and `docs/stories/` without duplicating README or inventing requirements.
3. Establish three tracks (quick fix, feature, architecture/platform) and durable templates/state files (`.ai/`).
4. Document verified OpenCode v2.5.1 model routing (`.ai/MODEL_ROUTING.md`) using only models returned by `opencode models`; no automatic provider/billing expansion.
5. Validate and extend `opencode.jsonc` only with schema-supported options: default/small task model, automatic compaction, and tool-output truncation limits; preserve existing permission rules and instructions. Do not enable deprecated settings, unnecessary agents, or MCP integrations.
6. Define a lightweight metrics log (`.ai/METRICS.md`) using existing tool/provider data; no new observability infrastructure.

## Consequences

- Cross-agent handoff and resumption rely on Markdown files and task state instead of conversation history.
- Context files must be kept current when architecture/structure changes; stale docs become misleading, so CODE_MAP/ADR updates are part of done criteria.
- `AGENTS.md` remains small; detailed docs are read on demand, reducing baseline token cost.
- Default OpenCode model is a verified free model; manual switching is required for higher tiers until/unless automatic switching is configured. Subscription/usage behavior remains constrained by the configured provider.
- No application code, dependencies, schema, or runtime behavior changes are introduced by this framework.

## Alternatives considered

- **Full BMAD installation:** rejected for overhead and duplication with existing docs; use lightweight tracks selected by task risk.
- **Copying detailed docs into AGENTS.md:** rejected due to persistent token cost and drift.
- **Configuring automatic multi-model routing:** not applied; support/availability not verified and could incur unintended provider consumption.
- **Custom review/planning agents:** not added; built-in `plan`, `build`, and `explore` agents exist, and review can use a fresh session/model switch when risk justifies it.
