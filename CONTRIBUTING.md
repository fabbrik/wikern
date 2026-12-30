# Contributing to Wikern

Wikern is an early development preview. Bug reports, integration feedback, documentation improvements, and focused pull requests are welcome. Discuss substantial features or architectural changes in an issue before implementing them.

## Set up and validate

Follow the [local quick start](README.md#quick-start). Use Node.js 24 or newer and pnpm 10.18.0, as declared in `package.json`. Install dependencies with `pnpm install --frozen-lockfile`.

Run `pnpm verify` before submitting a pull request. Database behavior changes also need integration coverage against a running, migrated Docker Compose stack. Read the [test strategy](docs/TEST_STRATEGY.md) for networking requirements and known environment constraints; state explicitly which checks passed and which could not run.

## Prepare a change

Keep changes focused and add tests for changed behavior. Preserve tenant isolation, append-only page history, source provenance, and package boundaries. Use the [code map](docs/CODE_MAP.md) to find the relevant module and follow the [conventions](docs/CONVENTIONS.md). Migrations are [forward-only](migrations/README.md).

Update affected documentation and distinguish implemented behavior from planned features. Describe the problem, resulting behavior, and validation in the pull request. Include reproduction steps and expected versus actual behavior in bug reports.

Repository automation and agent-assisted contributions follow [AGENTS.md](AGENTS.md), including task-state updates and architectural approval requirements. Human contributors can use those records for context; a documentation fix does not need a new product story.

## Security and contributions

Do not include credentials, tokens, customer documents, personal data, or local environment files in issues or changes. Report vulnerabilities through the private channel in [SECURITY.md](SECURITY.md).

Unless explicitly stated otherwise, contributions intentionally submitted for inclusion in Wikern are provided under the [Apache License, Version 2.0](LICENSE), as described in its contribution terms. Submit only material you own or are authorized to contribute, and preserve any applicable third-party notices.
