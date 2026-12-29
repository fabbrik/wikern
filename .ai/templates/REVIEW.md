# Review — <task/story id>

- **Date:** YYYY-MM-DD
- **Reviewer/model:** <independent model/session if required>
- **Scope:** `git diff` and relevant context only; do not rescan whole repository
- **Base/head:** <commit/working tree>

## Acceptance and criteria check

| Criterion | Result | Evidence |
|---|---|---|
| <acceptance criterion> | Pass/Fail/Not checked | <test/diff reference> |

## Findings

Record confirmed defects separately from potential risks. Do not implement unrelated suggestions automatically.

### Confirmed defects (severity: critical/high/medium/low)

- **<severity>** — `<file:line>` — <issue, evidence, suggested fix/owner>

### Potential risks / unverified assumptions

- **<risk>** — <impact/likelihood/verification needed>

### Positive observations

- <notable strengths, if any>

## Checklist

- Correctness and edge cases:
- Architectural/package boundary compliance:
- Security/tenant isolation/authorization:
- Concurrency/transactions:
- Error handling:
- Performance:
- Maintainability/technical debt:
- Test coverage and meaningful assertions:
- Backward compatibility:
- Documentation/status honesty:

## Validation evidence

- Commands actually run:
- Not run / reasons:
- Residual risk / recommend follow-up:
