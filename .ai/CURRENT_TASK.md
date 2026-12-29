# Current Task

- **Task ID:** 2026-12-29-bmad-lean-framework
- **Title:** Install lightweight BMAD Lean persistent development framework
- **Status:** Completed (report to user; uncommitted in working tree)
- **Track:** C — architecture/platform/process (human-facing framework change, no application behavior change)
- **Workflow:** `.ai/workflows/ARCHITECTURE.md`
- **Context loaded:** L0/L1 repo assessment (root configs, package/app manifests, docs, CI, runbooks index, check-architecture header/edges, OpenCode v2.5.1 + available models/schema); no full source scan.

## Objective

Establish concise cross-agent context, progressive loading, lightweight quick-fix/feature/architecture workflows, model routing, token policy, task-state/handoff, review, and metrics without modifying application functionality or adding dependencies.

## Acceptance criteria

- `AGENTS.md` concise and functional; details referenced on demand.
- Context docs/code map/workflows/templates/state/model/token/metrics files exist and are repository-grounded.
- `opencode.jsonc` changes validated against OpenCode v2.5.1 schema/runtime; existing permissions/instructions preserved.
- No application code/schema/dependency changes; `pnpm verify` passes.

## Next action

Review the diff, then commit locally if desired (do not push/publish without explicit approval). Start the next engineering task by updating this file and `.ai/STATE.md`; read only the relevant L1/L2 context.
