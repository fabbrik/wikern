/**
 * @wikern/identity — public interface.
 *
 * Sole writer (AD-9) of: User, Agent, Credential, Role, EffectivePermissionSet, AuthorizationEpoch, Organization, Workspace, Space, Collection.
 *
 * Only this file is exported. Implementation lives in ./internal and is not
 * reachable from other packages — see package.json "exports".
 *
 * Implemented today: tenant-scoped agents and hashed bearer credentials (ADR 0002).
 * Users, roles, and effective permission sets remain planned.
 */
export {
  createAgent,
  issueCredential,
  authenticateCredential,
  revokeCredential,
  parseCredentialToken,
  formatCredentialToken,
  hashCredentialSecret,
  allowsAction,
  InvalidCredentialError,
  InvalidIdentityInputError,
  AgentNotFoundError,
  CredentialNotFoundError,
  CREDENTIAL_TOKEN_PREFIX,
  CREDENTIAL_TOKEN_VERSION,
  type Agent,
  type AgentCredential,
  type IssuedCredential,
  type AuthenticatedAgent,
  type CredentialTokenParts,
  type IssueCredentialInput,
  type AuthenticateOptions,
} from './internal/credentials.ts';

export const MODULE_NAME = 'identity' as const;
