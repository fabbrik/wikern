# Contributing to Wikern

Wikern is an early development preview. Please open an issue to discuss bugs, integration needs, or proposed changes. Focused pull requests are welcome.

Unless explicitly stated otherwise, contributions intentionally submitted for inclusion in Wikern are provided under the [Apache License, Version 2.0](LICENSE), as described in its contribution terms. Submit only material you own or are authorized to contribute, and preserve any applicable third-party notices.

Use Node.js 24 or newer and the pnpm version declared in `package.json`. Run `pnpm verify` before proposing a change. Changes involving database behavior also need the integration suite against the Docker Compose development stack.

Keep changes focused. Preserve tenant isolation, page history, source provenance, and module boundaries. Distinguish implemented behavior from roadmap intentions in documentation.

Do not include credentials, customer documents, personal data, or local environment files in issues or changes.
