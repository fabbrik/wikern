# Security

## Supported use

Wikern is a development preview. No release is currently supported for production use.

Agent credentials and effective-permission checks are implemented for HTTP and MCP. HTTP also supports admin-provisioned password login and revocable user sessions. These controls do not make the preview production-ready: MFA, SSO, self-service password recovery, and per-resource access controls are not implemented. See [identity administration](docs/IDENTITY.md) for the current boundaries.

The Docker Compose stack publishes service ports, contains public development credentials, and enables an API tenant-header fallback that bypasses permission checks. Keep it on a trusted local machine and do not expose it to the internet. Never use development credentials for a deployed service or commit real credentials, tokens, or private source documents.

## Reporting a vulnerability

Use GitHub's private [Report a vulnerability](https://github.com/fabbrik/wikern/security/advisories/new) form. Include the affected commit or version, impact, and minimal reproduction steps with synthetic data. Do not include real credentials or customer documents, and do not disclose exploit details in a public issue.

There is no guaranteed response time during this development stage. If the private reporting form is unavailable, open an issue requesting a private contact channel without including vulnerability details.
