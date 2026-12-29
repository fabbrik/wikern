# Track A — Quick Fix

Use for small bug fixes, config corrections, localized refactors, or simple test corrections. Do not invoke product/architecture ceremony unless root cause reveals architectural impact.

## Steps

1. **Identify the problem** from user input and acceptance criteria; load L0 context, then L1 code-map row.
2. **Locate affected files** with targeted search/listings; do not rescan the repo.
3. **Investigate root cause** in the narrowest relevant source/tests/direct deps; form a testable hypothesis.
4. **Implement the smallest correct change** using direct edits; preserve boundaries/security/status honesty.
5. **Run targeted validation**, then `pnpm verify` before handoff. If DB behavior changed, run relevant integration tests against Compose.
6. **Update task state**: concise entry in `.ai/CURRENT_TASK.md`/`.ai/STATE.md` (files, root cause, validation, next action); update docs/CODE_MAP only if behavior/structure changed.
7. **Stop** and report important decisions, exact validation, and any unverified gaps.

## Guardrails

- Preserve existing conventions; add no unnecessary dependencies or unrelated changes.
- Never weaken tests/security or disable validation to pass.
- If the fix requires a new package edge, migration, security-boundary change, or wider refactor: escalate to Track B/C.
- Failure protocol: after two failed attempts on the same issue, stop, reassess/escalate or ask.
