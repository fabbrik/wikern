/**
 * @wikern/identity — public interface.
 *
 * Sole writer (AD-9) of: User, Agent, Credential, Role, EffectivePermissionSet, AuthorizationEpoch, Organization, Workspace, Space, Collection.
 *
 * Only this file is exported. Implementation lives in ./internal and is not
 * reachable from other packages — see package.json "exports".
 *
 * Implemented today: tenant-scoped agents and hashed bearer credentials (ADR 0002),
 * scoped action authorization, users/roles/role assignments, authorization epoch,
 * effective permission resolution (ADR 0003), and admin-provisioned user
 * passwords plus opaque tenant-scoped sessions (ADR 0004). Self-service
 * registration, OIDC/SSO, password reset, and per-resource ACLs remain planned.
 */
export {
  createAgent,
  listAgents,
  issueCredential,
  listCredentials,
  authenticateCredential,
  revokeCredential,
  rotateCredential,
  parseCredentialToken,
  formatCredentialToken,
  hashCredentialSecret,
  allowsAction,
  InvalidCredentialError,
  InvalidIdentityInputError,
  AgentNotFoundError,
  CredentialNotFoundError,
  CredentialNotActiveError,
  CREDENTIAL_TOKEN_PREFIX,
  CREDENTIAL_TOKEN_VERSION,
  type Agent,
  type AgentCredential,
  type IssuedCredential,
  type AuthenticatedAgent,
  type CredentialTokenParts,
  type IssueCredentialInput,
  type RotateCredentialInput,
  type RotatedCredential,
  type AuthenticateOptions,
} from './internal/credentials.ts';

export {
  getAuthorizationEpoch,
  bumpAuthorizationEpoch,
} from './internal/authorization.ts';

export {
  normalizeEmail,
  assertPasswordInput,
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  MAX_EMAIL_LENGTH,
} from './internal/validation.ts';

export {
  createRole,
  listRoles,
  setRoleScopes,
  deleteRole,
  createUser,
  listUsers,
  assignRoleToAgent,
  assignRoleToUser,
  listRoleAssignments,
  removeRoleFromAgent,
  removeRoleFromUser,
  RoleNotFoundError,
  UserNotFoundError,
  RoleNameConflictError,
  RoleInUseError,
  UserEmailConflictError,
  type Role,
  type AppUser,
  type RoleAssignment,
  type RoleAssignmentListing,
  type CreateRoleInput,
} from './internal/roles.ts';

export {
  USER_SESSION_TOKEN_PREFIX,
  USER_SESSION_TTL_SECONDS,
  InvalidUserCredentialsError,
  InvalidUserSessionError,
  UserSessionNotFoundError,
  hashUserPassword,
  verifyUserPassword,
  hashUserSessionSecret,
  formatUserSessionToken,
  parseUserSessionToken,
  authenticateUserPassword,
  setUserPassword,
  listUserSessions,
  createUserSession,
  authenticateUserSession,
  revokeUserSession,
  revokeUserSessions,
  type UserSession,
  type IssuedUserSession,
  type AuthenticatedUserSession,
  type UserSessionTokenParts,
  type SessionOptions,
  type PasswordUser,
  type SetUserPasswordResult,
} from './internal/user-auth.ts';

export {
  resolveEffectivePermissionSet,
  evaluateAgentPermission,
  evaluateUserPermission,
  type AgentPermissionInput,
  type EffectivePermissionSet,
  type ResolvePermissionInput,
} from './internal/permissions.ts';

export const MODULE_NAME = 'identity' as const;
