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
| 2026-12-29 | STORY-0001 HTTP wiki API | `opencode/deepseek-v4.1-flash-free` (session) | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | 2 test failures fixed during implementation (unknown-field stripping expectation; audit assertion now checks transactional outbox) | `node --test tests/unit/wiki-api.test.ts` (5 pass); Compose-network `tests/integration/wiki-api.test.ts` (2 pass); `pnpm verify` (220 unit tests pass) | 0 | completed; full integration suite not run (minio/mc image unavailable) |
| 2026-12-29 | STORY-0002 HTTP wiki reads | `opencode/deepseek-v4.1-flash-free` (session) | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | 1 test failure fixed during implementation (OpenAPI regex matched response media "content") | `node --test tests/unit/wiki-api.test.ts` (9 pass); Compose-network `tests/integration/wiki-api.test.ts` (3 pass); `pnpm verify` (224 unit tests pass) | 0 | completed; full integration suite not run (minio/mc image unavailable) |
| 2026-12-29 | STORY-0003 idempotency hardening | `opencode/deepseek-v4.1-flash-free` (session) | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | 0 failed validations | `pnpm run typecheck`; unit 9 pass; Compose-network `api-contract` + `wiki-api` 28 pass; `pnpm verify` (224 unit tests pass) | 0 | completed; previously noted concurrent same-key defect closed |
| 2026-12-29 | STORY-0004 HTTP history/traversal | `opencode/deepseek-v4.1-flash-free` (session) | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | 0 failed validations | `pnpm run typecheck`; unit 9 pass; Compose-network `wiki-api` 4 pass; `pnpm verify` (224 unit tests pass) | 0 | completed; full integration suite not run (minio/mc image unavailable) |

Notes:
- Token/cost fields were not queried from `opencode stats`; they remain honestly `unavailable` rather than estimated.
- Future rows may summarize per task; archive older rows with state if needed instead of growing indefinitely.
