# Track C — Architecture and Platform Development

Use for new applications, major architectural changes, distributed/cross-service work, security-sensitive functionality, database migrations, or major infrastructure changes. Require human approval for material architectural decisions before implementation.

## Steps

1. **Business analysis:** clarify objective, users/surfaces affected, constraints, and success criteria; reuse existing PRD/project context.
2. **Requirements:** capture acceptance criteria, scope, non-goals, and risks in a story from `.ai/templates/STORY.md`.
3. **Architecture assessment:** map affected modules/edges/data flow; check `docs/ARCHITECTURE.md`, `check-architecture.ts`, package boundaries, RLS/tenant isolation, config roles, append-only/provenance, and failure behavior.
4. **ADR creation:** record decision/alternatives/consequences in `docs/adr/NNNN-*.md` from `.ai/templates/ADR.md`; obtain explicit human approval before material implementation.
5. **Risk assessment:** identify security, data loss/migration, concurrency, rollback/compatibility, operational, and token/cost risks; note mitigations/verification.
6. **Story decomposition:** split into incremental, independently testable slices.
7. **Incremental implementation:** preserve boundaries and conventions; minimal changes; add tests; update CODE_MAP/ADR as needed.
8. **Integration testing:** run targeted tests then `pnpm verify`; run `pnpm test:integration` with Docker Compose for database/API/MCP/worker behavior. Ensure migrations are forward-only with RLS/policy rules.
9. **Security validation:** verify no secrets/logging leaks, tenant/authorization boundaries preserved, no validation weakened, destructive/irreversible actions require approval.
10. **Independent review:** inspect `git diff` + relevant context; use a different model/session when risk/complexity justifies; record severity findings and separate confirmed defects from potential risks in `.ai/REVIEW.md`.
11. **Documentation:** update affected docs/code map/story/state honestly (implemented vs planned).
12. **Task-state persistence:** update `.ai/CURRENT_TASK.md`, `.ai/STATE.md` (and metrics/handoff as useful); report exact validation, unverified assumptions, blockers, and next action.

## Guardrails

- Stop after two failed attempts on the same issue; reassess root cause/escalate model (`MODEL_ROUTING.md`) or ask human.
- Never disable tests, weaken security/RLS, expose credentials, or introduce unrelated architectural changes to make progress.
- Ask before destructive operations, irreversible migrations, production deploys, security-boundary changes, `git push`, or release publication.
