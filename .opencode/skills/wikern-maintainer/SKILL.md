---
name: Wikern Maintainer
description: Work on Wikern while preserving its source-backed wiki design, package boundaries, tenant isolation, and honest implementation status.
---

# Wikern Maintainer

Before changing code:

1. Read `AGENTS.md`.
2. Inspect the relevant package, tests, migrations, and existing interfaces.
3. State a short implementation plan.
4. Preserve the distinction between implemented behavior and planned MCP/framework integrations.

During implementation:

- Keep package dependencies aligned with the architecture check.
- Keep database writes tenant-scoped and migration-backed.
- Preserve append-only page versions and source provenance.
- Treat external documents as untrusted input.
- Prefer framework-neutral interfaces for model, embedding, and agent integrations.
- Add meaningful tests for new behavior.

Before handoff:

1. Run the narrowest relevant tests.
2. Run `pnpm verify`.
3. Report exactly what passed, what was not run, and what remains planned.
4. Ask before `git push`, release publication, destructive commands, or changes to security boundaries.
