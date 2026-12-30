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
| 2026-12-29 | Project rename to Wikern | `opencode/deepseek-v4.1-flash-free` (session) | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | 0 failed validations | `pnpm install --frozen-lockfile`; architecture/typecheck; 224 unit pass; fresh-stack migrations + `api-contract`/`wiki-api` 28 pass | 0 | completed; historical migrations updated for role rename per maintainer request |
| 2026-12-29 | STORY-0005 agent bearer auth | `opencode/deepseek-v4.1-flash-free` (session) | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | 1 async reply-unwrapping bug fixed during implementation | unit 12 pass; Compose-network `auth`+`api-contract`+`wiki-api` 31 pass; `pnpm verify` (227 unit tests pass) | 0 | completed; authorization/scopes + MCP auth remain follow-ups |
| 2026-12-29 | STORY-0006 scoped authorization | `opencode/deepseek-v4.1-flash-free` (session) | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | 0 failed validations | migration 0014 applied; unit 20 targeted; Compose-network `auth`+`api-contract`+`wiki-api` 32 pass and `health`+`rate-limit`+`tenant-isolation` 39 pass; `pnpm verify` (228 unit tests pass) | 0 | completed; full user/role/ACL remain follow-ups |
| 2026-12-29 | STORY-0007 MCP credential auth | `opencode/deepseek-v4.1-flash-free` (session) | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | 1 test assertion order fix during implementation | unit targeted + full `pnpm verify` (236 unit tests pass); Compose-network `mcp-auth` 4 pass and `wiki-loop`+`mcp-official-client`+`auth` 7 pass | 0 | completed; full integration suite not run (minio/mc image unavailable) |
| 2026-12-29 | STORY-0008 roles/effective permissions | `opencode/deepseek-v4.1-flash-free` (session) | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | 1 architecture check failure fixed (test SQL interpolation); 1 unit stub updated (agent existence lookup); 1 integration assertion corrected after adding cross-tenant agent check | migration 0015 applied (15/15); `pnpm verify` passed (239 unit tests); Compose-network `auth`+`roles`+`mcp-auth`+`api-contract`+`wiki-loop`+`mcp-official-client`+`tenant-isolation`+`health`+`rate-limit` 80 pass | 1 (maintainer approved ADR 0003 via "proceed") | completed; user login/sessions, role admin API/UI, per-resource ACLs, permission caching remain future; full integration suite not run (minio/mc image unavailable) |

Notes:
- Token/cost fields were not queried from `opencode stats`; they remain honestly `unavailable` rather than estimated.
- Future rows may summarize per task; archive older rows with state if needed instead of growing indefinitely.
