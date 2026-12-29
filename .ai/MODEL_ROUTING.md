# Model Routing

Verified against installed **OpenCode v2.5.1** and `opencode models` on 2026-12-29. Only model identifiers returned by `opencode models` are listed. Do not invent identifiers or enable providers outside the configured subscription.

## Configured defaults

- Project default in `opencode.jsonc`: `opencode/deepseek-v4.1-flash-free` (free, verified available).
- Small auxiliary tasks (`title`, `summary` agents) use the same free model; `small_model` is deprecated in the v2.5.1 config schema and is not used.
- Automatic per-task model switching is **not configured** (support/availability not verified). Switch manually when the tier warrants it, for example:
  `opencode run --model opencode-go/deepseek-v4.1-flash ...`
  or choose the model in the session UI (interactive selection was not exercised in this validation).

`opencode-go/*` models are available under the configured OpenCode Go provider. `openrouter/*` identifiers also appear in `opencode models`, but they may involve separate pay-as-you-go billing; **do not select them automatically**.

## Tiers (verified available IDs)

| Tier | When to use | Recommended models (verified) |
|---|---|---|
| **Tier 1 — Economical/free** | Docs, simple tests, formatting, small localized changes, straightforward generation, basic discovery | `opencode/deepseek-v4.1-flash-free` (default), `opencode/flint-v1.1-free`, `opencode/mimo-v2.6-flash-free`, `opencode/nemotron-3.5-lightning-free`, `opencode/hy4-flash-free`; economical Go Plus options: `opencode-go/deepseek-v4.1-flash-fast`, `opencode-go/glm-5.3-flash` |
| **Tier 2 — Standard engineering** | Daily implementation, business logic, APIs, moderate refactoring, integration work, normal debugging | `opencode-go/deepseek-v4.1-flash`, `opencode-go/glm-5.3`, `opencode-go/qwen3.7-plus`, `opencode-go/kimi-k3.2-flash`, `opencode-go/minimax-m3` |
| **Tier 3 — Advanced engineering** | Complex debugging, architecture, distributed/concurrency issues, difficult refactoring, security-sensitive changes | `opencode-go/deepseek-v4-pro`, `opencode-go/glm-5.4`, `opencode-go/kimi-k3.1-pro`, `opencode-go/gemini-4-argon` |
| **Tier 4 — Premium escalation** | Persistent unresolved problems, critical architecture/security decisions, high-risk changes cheaper models could not resolve | `opencode-go/gpt-6-luna`, `opencode-go/gpt-5.6-luna`, `opencode-go/kimi-k3.1-pro`, `opencode-go/claude-haiku-5-5`, `opencode-go/gemini-4-argon` — manual escalation only |

Notes:
- Reasoning effort variants were only verified for some models in `opencode debug config` (`opencode-go/deepseek-v4.1-flash`: low/high/max; `opencode-go/gemini-4-argon`: low/medium/high). Do not assume variants for other models; use the provider default unless verified.
- Prefer GLM/DeepSeek economical options for routine work; reserve GPT/Claude/Kimi/Gemini advanced options for Tier 3/4 justification. Subscription allowance consumption is not visible in repo tooling; check provider usage UI/statistics externally and do not assume zero cost.
- After two failed attempts on the same issue, stop, reassess root cause/assumptions, consider escalating one tier or switching model manually, and ask a human if blocked.

## Context effort matching

- Low effort: mechanical/docs/config edits with clear acceptance criteria.
- Medium effort: normal implementation, tests, debugging with a narrow failure.
- High effort: cross-module/concurrency/security/architecture investigation.
- Avoid maximum/default-high reasoning for routine work; preserve stable prompt prefixes where provider caching applies, without assuming caching eliminates quota consumption.

## Review routing

Use built-in `plan` for planning and `build` for implementation; `explore`/`general` subagents only when justified. For independent review of high-risk changes, use a fresh session or manually switch to a different/different-tier model and record findings in `.ai/REVIEW.md`. No custom review agent is enabled by default to avoid unnecessary agent/config surface.
