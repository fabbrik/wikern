# Token Policy

Primary objective: minimize cost per successfully completed and validated engineering task without weakening quality, security, or architecture.

## Input optimization

- Load only relevant context levels (L0–L3 in `AGENTS.md`); prefer `docs/CODE_MAP.md` and existing docs over rediscovery.
- Use targeted `grep`/`glob`/listings and partial file ranges; do not send entire repositories or reread unchanged files in the same session.
- Keep stable instruction prefixes concise; preserve prompt-cache-friendly prefixes when supported, but never assume caching eliminates quota consumption.
- Reuse existing requirements/architecture/runbooks; do not duplicate documentation.

## Output optimization

- Do not narrate routine tool calls or repeat user requirements.
- Apply changes directly with editing tools; do not print full files in chat unless requested.
- Report only important decisions, changed files, exact validation evidence, risks/blockers, and unverified assumptions.
- Avoid unnecessary docs generation; update only affected context maps/ADRs/state.

## Reasoning optimization

- Match reasoning effort to task: low for straightforward edits/docs, medium for normal implementation, high for complex debugging/concurrency/architecture/security; avoid maximum by default.
- Do not repeatedly reconsider settled decisions without new evidence. Escalate model/tier per `.ai/MODEL_ROUTING.md` when stuck, after two failed attempts on the same issue.

## Tool optimization

- Prefer deterministic tools (compiler/typecheck, architecture check, unit/integration tests, git diff) over LLM reasoning.
- Limit search/command output (pipe to `head`/`tail`, filter logs); avoid repeated identical commands and unbounded loops.
- Avoid unnecessary MCP calls/agents; no multiple agents unless explicitly justified.
- Preserve required integration validation; do not skip required tests merely to save tokens.

## OpenCode config alignment (verified v2.5.1)

- `opencode.jsonc` sets `compaction.auto: true` (default behavior; supported by schema). Do not configure aggressive compaction/keep-budget overrides without measuring summarization/cache overhead.
- `compaction.prune` is marked **deprecated** in the v2.5.1 schema; it is intentionally not enabled. `small_model` is deprecated; small tasks use `agents.title`/`agents.summary` model overrides.
- `tool_output` limits truncation to `max_lines: 400`, `max_bytes: 20000` (supported schema); large tool outputs are truncated/saved to disk, so inspect filtered slices rather than full logs.
- Existing permissions deny reading `.env`/`.env.*` (except `.env.example`) and restrict `git push`/`reset` to ask, `git clean` to deny, external directories to ask. `.gitignore` excludes dependency/build/cache outputs. No project MCP server or extra agents are auto-enabled.
- Validate config changes with `opencode debug config`/`opencode debug agents`; do not add unsupported properties.

## Persistent state efficiency

- Keep `.ai/CURRENT_TASK.md` and `.ai/STATE.md` concise (task id, status, files, decisions, validation, remaining/blockers/next action); archive old entries rather than letting state grow indefinitely.
- Task state is a handoff aid, not proof of validation; include exact commands/results.
