/**
 * @waiqi/identity — public interface.
 *
 * Sole writer (AD-9) of: User, Agent, Credential, Role, EffectivePermissionSet, AuthorizationEpoch, Organization, Workspace, Space, Collection.
 *
 * Only this file is exported. Implementation lives in ./internal and is not
 * reachable from other packages — see package.json "exports".
 *
 * Story 1.1 creates this boundary. Behaviour arrives in later stories.
 */
export const MODULE_NAME = 'identity' as const;
