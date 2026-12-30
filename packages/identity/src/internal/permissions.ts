/**
 * Effective permission resolution (ADR 0003).
 *
 * - Agent with no role assignments: credential scopes alone (ADR 0002 behavior).
 * - Agent with role assignments: role-union allows action AND credential scopes
 *   allow action (credential caps roles; either empty grant fails closed).
 * - User: role-union allows action (no roles fails closed).
 *
 * Resolution runs inside the caller's tenant unit of work and reads current
 * rows on every request/tool call; nothing is cached. Lookup failures throw so
 * callers deny rather than fall back (NFR-39).
 */

import type { UnitOfWork } from '@wikern/shared';
import { getAuthorizationEpoch } from './authorization.ts';
import { AgentNotFoundError } from './credentials.ts';
import { UserNotFoundError } from './roles.ts';
import { allowsAction } from './scopes.ts';
import { assertUuid } from './validation.ts';

export interface AgentPermissionInput {
  readonly hasRoleAssignments: boolean;
  readonly roleScopes: readonly string[];
  readonly credentialScopes: readonly string[];
}

/** Pure effective decision for an agent credential. */
export function evaluateAgentPermission(input: AgentPermissionInput, action: string): boolean {
  if (!input.hasRoleAssignments) return allowsAction(input.credentialScopes, action);
  return allowsAction(input.roleScopes, action) && allowsAction(input.credentialScopes, action);
}

/** Pure effective decision for a user principal (role grants only). */
export function evaluateUserPermission(roleScopes: readonly string[], action: string): boolean {
  return allowsAction(roleScopes, action);
}

export interface EffectivePermissionSet {
  readonly tenantId: string;
  readonly principalType: 'agent' | 'user';
  readonly principalId: string;
  readonly credentialId: string | null;
  readonly authorizationEpoch: number;
  readonly roleIds: readonly string[];
  readonly roleScopes: readonly string[];
  readonly credentialScopes: readonly string[];
  /** Evaluate an action against this resolved set. Wildcards are not flattened. */
  readonly allows: (action: string) => boolean;
}

export type ResolvePermissionInput =
  | {
      readonly kind: 'agent';
      readonly agentId: string;
      readonly credentialId: string;
      readonly credentialScopes: readonly string[];
    }
  | { readonly kind: 'user'; readonly userId: string };

interface RoleIdRow {
  role_id: string;
}

interface ScopeRow {
  scope: string;
}

const SELECT_AGENT_ROLE_IDS_SQL = `
  SELECT role_id
  FROM agent_role
  WHERE tenant_id = $1 AND agent_id = $2
  ORDER BY role_id;
`;

const SELECT_USER_ROLE_IDS_SQL = `
  SELECT role_id
  FROM user_role
  WHERE tenant_id = $1 AND user_id = $2
  ORDER BY role_id;
`;

const SELECT_ROLE_SCOPES_SQL = `
  SELECT DISTINCT scope
  FROM role_scope
  WHERE tenant_id = $1 AND role_id = ANY($2::uuid[])
  ORDER BY scope;
`;

async function roleScopesFor(uow: UnitOfWork, roleIds: readonly string[]): Promise<string[]> {
  if (roleIds.length === 0) return [];
  const result = (await uow.client.query(SELECT_ROLE_SCOPES_SQL, [uow.tenantId, roleIds])) as {
    rows: ScopeRow[];
  };
  return result.rows.map((row) => row.scope);
}

export async function resolveEffectivePermissionSet(
  uow: UnitOfWork,
  input: ResolvePermissionInput,
): Promise<EffectivePermissionSet> {
  const authorizationEpoch = await getAuthorizationEpoch(uow);

  if (input.kind === 'agent') {
    const agentId = assertUuid(input.agentId, 'agentId');
    const credentialId = assertUuid(input.credentialId, 'credentialId');
    const agent = (await uow.client.query('SELECT id FROM agent WHERE id = $1;', [agentId])) as {
      rows: Array<{ id: string }>;
    };
    if (agent.rows[0] === undefined) throw new AgentNotFoundError(agentId);

    const roleIdsResult = (await uow.client.query(SELECT_AGENT_ROLE_IDS_SQL, [
      uow.tenantId,
      agentId,
    ])) as { rows: RoleIdRow[] };
    const roleIds = roleIdsResult.rows.map((row) => row.role_id);
    const roleScopes = await roleScopesFor(uow, roleIds);
    const credentialScopes = [...input.credentialScopes];
    const decision = {
      hasRoleAssignments: roleIds.length > 0,
      roleScopes,
      credentialScopes,
    };
    return {
      tenantId: uow.tenantId,
      principalType: 'agent',
      principalId: agentId,
      credentialId,
      authorizationEpoch,
      roleIds,
      roleScopes,
      credentialScopes,
      allows: (action) => evaluateAgentPermission(decision, action),
    };
  }

  const userId = assertUuid(input.userId, 'userId');
  const user = (await uow.client.query('SELECT id FROM app_user WHERE id = $1;', [
    userId,
  ])) as { rows: Array<{ id: string }> };
  if (user.rows[0] === undefined) throw new UserNotFoundError(userId);

  const roleIdsResult = (await uow.client.query(SELECT_USER_ROLE_IDS_SQL, [
    uow.tenantId,
    userId,
  ])) as { rows: RoleIdRow[] };
  const roleIds = roleIdsResult.rows.map((row) => row.role_id);
  const roleScopes = await roleScopesFor(uow, roleIds);

  return {
    tenantId: uow.tenantId,
    principalType: 'user',
    principalId: userId,
    credentialId: null,
    authorizationEpoch,
    roleIds,
    roleScopes,
    credentialScopes: [],
    allows: (action) => evaluateUserPermission(roleScopes, action),
  };
}
