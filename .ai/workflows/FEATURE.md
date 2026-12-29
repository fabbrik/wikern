# Track B — Feature Development

Use for new functionality, API/business-logic changes, moderate refactoring, or new integrations.

## Steps

1. **Load or create story:** read applicable story in `docs/stories/`; if missing, create from `.ai/templates/STORY.md`. Reuse existing requirements/architecture docs instead of duplicating them.
2. **Confirm acceptance criteria** and scope/out-of-scope; ask only if a material ambiguity blocks progress.
3. **Identify affected modules** using `docs/CODE_MAP.md`; read only relevant L1/L2 files/interfaces/tests.
4. **Evaluate architectural impact:** check package edges (`ALLOWED_EDGES`), RLS/tenant rules, append-only invariants, config boundary, provider seams, compatibility. If material architecture/migration/security-boundary change is needed, switch to Track C and request approval.
5. **Produce a concise implementation plan** in the story/task state.
6. **Implement incrementally** with smallest coherent changes; add meaningful tests.
7. **Run relevant tests** (targeted first, then `pnpm verify`; integration suite when DB/API/MCP behavior changes).
8. **Review changes** via `git diff` and relevant context; check correctness, architecture, security, error handling, tests, maintainability; record findings by severity in `.ai/REVIEW.md` if applicable.
9. **Update documentation and task state:** acceptance/story status, `docs/CODE_MAP.md` if structure/entry points changed, ADR if a material decision was made, `.ai/CURRENT_TASK.md`/`.ai/STATE.md`/`.ai/METRICS.md`.
10. **Stop** and report changed files, decisions, exact validation, risks/blockers, and next action. Do not push/publish without approval.
