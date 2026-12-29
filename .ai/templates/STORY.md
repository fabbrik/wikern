# STORY-<number>: <title>

- **Story ID:** STORY-<number>
- **Status:** Draft | Ready | In progress | In review | Done | Blocked
- **Track:** B — Feature | C — Architecture/platform
- **Owner/date:** <name/agent> — YYYY-MM-DD

## Objective

<one or two sentences describing the outcome>

## Business context

<why this matters; link existing requirements/docs rather than duplicating>

## Acceptance criteria

- [ ] <testable criterion 1>
- [ ] <testable criterion 2>

## Scope

- <in scope>

## Out of scope

- <explicit non-goals>

## Affected modules and files

- Modules (see `docs/CODE_MAP.md`):
- Relevant files/interfaces:
- Direct dependencies:

## Architecture constraints

- Package edges / `ALLOWED_EDGES` impact:
- Tenant/RLS/append-only/provenance impact:
- Config/security/status-honesty constraints:
- ADR required? yes/no (link `docs/adr/...`)

## Implementation steps

1. <incremental step>
2. <incremental step>

## Validation commands

- Targeted unit/integration tests:
- `pnpm verify`
- Integration (`pnpm test:integration` with Compose) if DB/API/MCP behavior changes:
- Other checks/demo smoke:

## Definition of done

- [ ] Acceptance criteria verified with evidence
- [ ] Tests added/updated, no tests weakened
- [ ] `pnpm verify` passes (and required integration tests)
- [ ] `docs/CODE_MAP.md`/ADR/docs updated if structure/decisions changed
- [ ] `.ai/CURRENT_TASK.md`, `.ai/STATE.md`, `.ai/METRICS.md` updated
- [ ] No secrets/unrelated changes; no push/release without approval

## Risks and dependencies

- <risk/dependency/mitigation>

## Decisions and validation notes

- <dated notes, exact commands/results, unverified assumptions>
