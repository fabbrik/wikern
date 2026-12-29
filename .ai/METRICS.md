# Engineering Metrics

Primary metric: **cost per successfully completed and validated engineering task**. Secondary: tokens per completed story, first-pass validation success, rework rate, defect rate, time to completion, human intervention rate.

## Data sources (no new infrastructure)

- Existing OpenCode statistics: `opencode stats` (shareable usage statistics) and provider/session usage where available.
- Provider usage/billing dashboards for subscription allowance/cost; do not fabricate unavailable numbers.
- Git history, CI/test outputs, task state, and `.ai/REVIEW.md` for validation/rework/defects/interventions.
- Do not add paid observability infrastructure for token tracking.

## Lightweight log

Append one compact row per completed task/story (or batch session stats); use `unavailable` rather than guessing:

| Date | Task/Story | Model(s) | Input tok | Output tok | Reasoning tok | Cached tok | Tool calls | Duration | Attempts/Failures | Validation | Human interventions | Result/Defects |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-29 | BMAD Lean framework installation | `opencode/deepseek-v4.1-flash-free` configured default (session model unchanged) | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | 0 failed validations recorded | `pnpm verify` passed (215 unit tests) + `opencode debug config/agents` | 0 | completed; docs/config only |

Notes:
- This installation did not query `opencode stats` for the session; token/cost fields remain honestly `unavailable` rather than estimated.
- Future rows may summarize per task; archive older rows with state if needed instead of growing indefinitely.
