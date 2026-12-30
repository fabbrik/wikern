/**
 * Users, roles, scope grants, and role assignments (ADR 0003).
 *
 * @wikern/identity is the sole writer of these tables (AD-9). Every mutation
 * that can change an effective permission set bumps the tenant authorization
 * epoch in the same transaction and writes an audit event. Role assignments
 * are idempotent: re-assigning an existing role returns the existing row
 * without another epoch bump or audit entry.
 */

import { audit, newId, type UnitOfWork } from '@wikern/shared';
import { bumpAuthorizationEpoch } from './authorization.ts';
import { AgentNotFoundError } from './credentials.ts';
import { normalizeScopes } from './scopes.ts';
import { assertNonEmptyText, assertUuid, MAX_NAME_LENGTH, normalizeEmail } from './validation.ts';

export class RoleNotFoundError extends Error {
  readonly code = 'role_not_found' as const;
  readonly ref: string;

  constructor(ref: string) {
    super(`role not found: ${ref}`);
    this.name = 'RoleNotFoundError';
    this.ref = ref;
  }
}

export class UserNotFoundError extends Error {
  readonly code = 'user_not_found' as const;
  readonly ref: string;

  constructor(ref: string) {
    super(`user not found: ${ref}`);
    this.name = 'UserNotFoundError';
    this.ref = ref;
  }
}

export class RoleNameConflictError extends Error {
  readonly code = 'role_name_conflict' as const;
  readonly roleName: string;

  constructor(roleName: string) {
    super(`role name already exists: ${roleName}`);
    this.name = 'RoleNameConflictError';
    this.roleName = roleName;
  }
}

export class UserEmailConflictError extends Error {
  readonly code = 'user_email_conflict' as const;
  readonly email: string;

  constructor(email: string) {
    super(`user email already exists in this tenant: ${email}`);
    this.name = 'UserEmailConflictError';
    this.email = email;
  }
}

export class RoleInUseError extends Error {
  readonly code = 'role_in_use' as const;
  readonly ref: string;
  readonly agentAssignments: number;
  readonly userAssignments: number;

  constructor(ref: string, agentAssignments: number, userAssignments: number) {
    super(
      `role is still assigned and cannot be deleted: ${ref} ` +
        `(agent assignments: ${agentAssignments}, user assignments: ${userAssignments})`,
    );
    this.name = 'RoleInUseError';
    this.ref = ref;
    this.agentAssignments = agentAssignments;
    this.userAssignments = userAssignments;
  }
}

export interface Role {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly createdAt: Date;
}

export interface AppUser {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly email: string | null;
  readonly createdAt: Date;
}

export interface RoleAssignment {
  readonly tenantId: string;
  readonly roleId: string;
  readonly principalId: string;
  readonly principalType: 'agent' | 'user';
  readonly assignedAt: Date;
  readonly assignedBy: string;
}

export interface RoleAssignmentListing extends RoleAssignment {
  readonly roleName: string;
}

interface RoleRow {
  id: string;
  tenant_id: string;
  name: string;
  created_at: Date;
}

interface UserRow {
  id: string;
  tenant_id: string;
  name: string;
  email: string | null;
  created_at: Date;
}

interface ScopeRow {
  role_id: string;
  scope: string;
}

interface AssignmentRow {
  assigned_at: Date;
  assigned_by: string;
}

function toRole(row: RoleRow, scopes: readonly string[]): Role {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    scopes,
    createdAt: row.created_at,
  };
}

function toUser(row: UserRow): AppUser {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    email: row.email,
    createdAt: row.created_at,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '23505'
  );
}

const INSERT_ROLE_SQL = `
  INSERT INTO role (id, tenant_id, name)
  VALUES ($1, $2, $3)
  RETURNING id, tenant_id, name, created_at;
`;

const INSERT_ROLE_SCOPE_SQL = `
  INSERT INTO role_scope (tenant_id, role_id, scope)
  VALUES ($1, $2, $3);
`;

export interface CreateRoleInput {
  readonly name: string;
  readonly scopes?: readonly string[];
}

/**
 * Create a tenant role and its scope grants. Empty scope lists are allowed by
 * the identity seam but fail closed during authorization; the CLI requires at
 * least one grant.
 */
export async function createRole(uow: UnitOfWork, input: CreateRoleInput): Promise<Role> {
  const name = assertNonEmptyText(input.name, 'name', MAX_NAME_LENGTH);
  const scopes = normalizeScopes(input.scopes ?? [], { allowEmpty: true });
  const id = newId();

  let result: { rows: RoleRow[] };
  try {
    result = (await uow.client.query(INSERT_ROLE_SQL, [id, uow.tenantId, name])) as {
      rows: RoleRow[];
    };
  } catch (error) {
    if (isUniqueViolation(error)) throw new RoleNameConflictError(name);
    throw error;
  }
  const row = result.rows[0];
  if (row === undefined) throw new Error('role insert returned no row');

  for (const scope of scopes) {
    await uow.client.query(INSERT_ROLE_SCOPE_SQL, [uow.tenantId, id, scope]);
  }

  await bumpAuthorizationEpoch(uow);
  await audit(uow, {
    actorType: 'system',
    actorId: 'system',
    action: 'role.created',
    resourceType: 'role',
    resourceId: id,
    changedFields: ['name', 'scopes'],
  });

  return toRole(row, scopes);
}

const SELECT_ROLES_SQL = `
  SELECT id, tenant_id, name, created_at
  FROM role
  ORDER BY created_at, id;
`;

const SELECT_ALL_ROLE_SCOPES_SQL = `
  SELECT role_id, scope
  FROM role_scope
  ORDER BY role_id, scope;
`;

export async function listRoles(uow: UnitOfWork): Promise<Role[]> {
  const roles = (await uow.client.query(SELECT_ROLES_SQL)) as { rows: RoleRow[] };
  const scopeRows = (await uow.client.query(SELECT_ALL_ROLE_SCOPES_SQL)) as { rows: ScopeRow[] };
  const scopesByRole = new Map<string, string[]>();
  for (const row of scopeRows.rows) {
    const list = scopesByRole.get(row.role_id) ?? [];
    list.push(row.scope);
    scopesByRole.set(row.role_id, list);
  }
  return roles.rows.map((row) => toRole(row, scopesByRole.get(row.id) ?? []));
}

const SELECT_ROLE_FOR_UPDATE_SQL = `
  SELECT id FROM role WHERE id = $1 FOR UPDATE;
`;

const DELETE_ROLE_SCOPES_SQL = `
  DELETE FROM role_scope WHERE tenant_id = $1 AND role_id = $2;
`;

/** Replace a role's scope grants atomically and bump the authorization epoch. */
export async function setRoleScopes(
  uow: UnitOfWork,
  roleId: string,
  scopes: readonly string[],
): Promise<readonly string[]> {
  assertUuid(roleId, 'roleId');
  const normalized = normalizeScopes(scopes, { allowEmpty: true });

  const found = (await uow.client.query(SELECT_ROLE_FOR_UPDATE_SQL, [roleId])) as {
    rows: Array<{ id: string }>;
  };
  if (found.rows[0] === undefined) throw new RoleNotFoundError(roleId);

  await uow.client.query(DELETE_ROLE_SCOPES_SQL, [uow.tenantId, roleId]);
  for (const scope of normalized) {
    await uow.client.query(INSERT_ROLE_SCOPE_SQL, [uow.tenantId, roleId, scope]);
  }

  await bumpAuthorizationEpoch(uow);
  await audit(uow, {
    actorType: 'system',
    actorId: 'system',
    action: 'role.scopes_updated',
    resourceType: 'role',
    resourceId: roleId,
    changedFields: ['scopes'],
  });

  return normalized;
}

const SELECT_ROLE_FOR_UPDATE_TENANT_SQL = `
  SELECT id
  FROM role
  WHERE id = $1 AND tenant_id = $2
  FOR UPDATE;
`;

const COUNT_ROLE_ASSIGNMENTS_SQL = `
  SELECT
    (SELECT count(*)::int FROM agent_role WHERE tenant_id = $1 AND role_id = $2) AS agent_assignments,
    (SELECT count(*)::int FROM user_role WHERE tenant_id = $1 AND role_id = $2) AS user_assignments;
`;

const DELETE_ROLE_SQL = `
  DELETE FROM role
  WHERE tenant_id = $1 AND id = $2
  RETURNING id;
`;

/**
 * Delete an unassigned role in the caller's tenant. Deleting an absent or
 * cross-tenant role is idempotent and returns false without bumping the epoch
 * or writing audit. A role with any agent/user assignment is refused with
 * {@link RoleInUseError}; operators must unassign it explicitly first so
 * deletion never silently changes principals' effective permissions.
 */
export async function deleteRole(uow: UnitOfWork, roleId: string): Promise<boolean> {
  assertUuid(roleId, 'roleId');

  const found = (await uow.client.query(SELECT_ROLE_FOR_UPDATE_TENANT_SQL, [
    roleId,
    uow.tenantId,
  ])) as { rows: Array<{ id: string }> };
  if (found.rows[0] === undefined) return false;

  const counts = (await uow.client.query(COUNT_ROLE_ASSIGNMENTS_SQL, [
    uow.tenantId,
    roleId,
  ])) as { rows: Array<{ agent_assignments: number; user_assignments: number }> };
  const agentAssignments = Number(counts.rows[0]?.agent_assignments ?? 0);
  const userAssignments = Number(counts.rows[0]?.user_assignments ?? 0);
  if (agentAssignments > 0 || userAssignments > 0) {
    throw new RoleInUseError(roleId, agentAssignments, userAssignments);
  }

  await uow.client.query(DELETE_ROLE_SCOPES_SQL, [uow.tenantId, roleId]);
  const deleted = (await uow.client.query(DELETE_ROLE_SQL, [uow.tenantId, roleId])) as {
    rows: Array<{ id: string }>;
  };
  if (deleted.rows[0] === undefined) throw new Error('role delete returned no row');

  await bumpAuthorizationEpoch(uow);
  await audit(uow, {
    actorType: 'system',
    actorId: 'system',
    action: 'role.deleted',
    resourceType: 'role',
    resourceId: roleId,
    changedFields: ['name', 'scopes'],
  });
  return true;
}

const INSERT_USER_SQL = `
  INSERT INTO app_user (id, tenant_id, name, email)
  VALUES ($1, $2, $3, $4)
  RETURNING id, tenant_id, name, email, created_at;
`;

export async function createUser(
  uow: UnitOfWork,
  input: { readonly name: string; readonly email?: string },
): Promise<AppUser> {
  const name = assertNonEmptyText(input.name, 'name', MAX_NAME_LENGTH);
  const email = input.email === undefined ? null : normalizeEmail(input.email);
  const id = newId();

  let result: { rows: UserRow[] };
  try {
    result = (await uow.client.query(INSERT_USER_SQL, [id, uow.tenantId, name, email])) as {
      rows: UserRow[];
    };
  } catch (error) {
    if (email !== null && isUniqueViolation(error)) throw new UserEmailConflictError(email);
    throw error;
  }
  const row = result.rows[0];
  if (row === undefined) throw new Error('user insert returned no row');

  await audit(uow, {
    actorType: 'system',
    actorId: 'system',
    action: 'user.created',
    resourceType: 'app_user',
    resourceId: id,
    changedFields: email === null ? ['name'] : ['name', 'email'],
  });

  return toUser(row);
}

const SELECT_USERS_SQL = `
  SELECT id, tenant_id, name, email, created_at
  FROM app_user
  ORDER BY created_at, id;
`;

export async function listUsers(uow: UnitOfWork): Promise<AppUser[]> {
  const result = (await uow.client.query(SELECT_USERS_SQL)) as { rows: UserRow[] };
  return result.rows.map(toUser);
}

const SELECT_AGENT_SQL = `SELECT id FROM agent WHERE id = $1;`;
const SELECT_USER_SQL = `SELECT id FROM app_user WHERE id = $1;`;

async function assertRoleExists(uow: UnitOfWork, roleId: string): Promise<void> {
  const result = (await uow.client.query(SELECT_ROLE_FOR_UPDATE_SQL, [roleId])) as {
    rows: Array<{ id: string }>;
  };
  if (result.rows[0] === undefined) throw new RoleNotFoundError(roleId);
}

const INSERT_AGENT_ROLE_SQL = `
  INSERT INTO agent_role (tenant_id, agent_id, role_id, assigned_by)
  VALUES ($1, $2, $3, 'system')
  ON CONFLICT (tenant_id, agent_id, role_id) DO NOTHING
  RETURNING assigned_at, assigned_by;
`;

const SELECT_AGENT_ROLE_SQL = `
  SELECT assigned_at, assigned_by
  FROM agent_role
  WHERE tenant_id = $1 AND agent_id = $2 AND role_id = $3;
`;

export async function assignRoleToAgent(
  uow: UnitOfWork,
  input: { readonly agentId: string; readonly roleId: string },
): Promise<RoleAssignment> {
  const agentId = assertUuid(input.agentId, 'agentId');
  const roleId = assertUuid(input.roleId, 'roleId');

  const agent = (await uow.client.query(SELECT_AGENT_SQL, [agentId])) as {
    rows: Array<{ id: string }>;
  };
  if (agent.rows[0] === undefined) throw new AgentNotFoundError(agentId);
  await assertRoleExists(uow, roleId);

  const inserted = (await uow.client.query(INSERT_AGENT_ROLE_SQL, [
    uow.tenantId,
    agentId,
    roleId,
  ])) as { rows: AssignmentRow[] };
  let row = inserted.rows[0];

  if (row === undefined) {
    const existing = (await uow.client.query(SELECT_AGENT_ROLE_SQL, [
      uow.tenantId,
      agentId,
      roleId,
    ])) as { rows: AssignmentRow[] };
    row = existing.rows[0];
    if (row === undefined) throw new Error('agent role assignment missing after conflict');
  } else {
    await bumpAuthorizationEpoch(uow);
    await audit(uow, {
      actorType: 'system',
      actorId: 'system',
      action: 'agent_role.assigned',
      resourceType: 'agent_role',
      resourceId: `${agentId}:${roleId}`,
      changedFields: ['agent_id', 'role_id', 'assigned_by'],
    });
  }

  return {
    tenantId: uow.tenantId,
    roleId,
    principalId: agentId,
    principalType: 'agent',
    assignedAt: row.assigned_at,
    assignedBy: row.assigned_by,
  };
}

const INSERT_USER_ROLE_SQL = `
  INSERT INTO user_role (tenant_id, user_id, role_id, assigned_by)
  VALUES ($1, $2, $3, 'system')
  ON CONFLICT (tenant_id, user_id, role_id) DO NOTHING
  RETURNING assigned_at, assigned_by;
`;

const SELECT_USER_ROLE_SQL = `
  SELECT assigned_at, assigned_by
  FROM user_role
  WHERE tenant_id = $1 AND user_id = $2 AND role_id = $3;
`;

export async function assignRoleToUser(
  uow: UnitOfWork,
  input: { readonly userId: string; readonly roleId: string },
): Promise<RoleAssignment> {
  const userId = assertUuid(input.userId, 'userId');
  const roleId = assertUuid(input.roleId, 'roleId');

  const user = (await uow.client.query(SELECT_USER_SQL, [userId])) as {
    rows: Array<{ id: string }>;
  };
  if (user.rows[0] === undefined) throw new UserNotFoundError(userId);
  await assertRoleExists(uow, roleId);

  const inserted = (await uow.client.query(INSERT_USER_ROLE_SQL, [
    uow.tenantId,
    userId,
    roleId,
  ])) as { rows: AssignmentRow[] };
  let row = inserted.rows[0];

  if (row === undefined) {
    const existing = (await uow.client.query(SELECT_USER_ROLE_SQL, [
      uow.tenantId,
      userId,
      roleId,
    ])) as { rows: AssignmentRow[] };
    row = existing.rows[0];
    if (row === undefined) throw new Error('user role assignment missing after conflict');
  } else {
    await bumpAuthorizationEpoch(uow);
    await audit(uow, {
      actorType: 'system',
      actorId: 'system',
      action: 'user_role.assigned',
      resourceType: 'user_role',
      resourceId: `${userId}:${roleId}`,
      changedFields: ['user_id', 'role_id', 'assigned_by'],
    });
  }

  return {
    tenantId: uow.tenantId,
    roleId,
    principalId: userId,
    principalType: 'user',
    assignedAt: row.assigned_at,
    assignedBy: row.assigned_by,
  };
}

interface AssignmentListingRow {
  role_id: string;
  role_name: string;
  principal_id: string;
  assigned_at: Date;
  assigned_by: string;
}

const SELECT_AGENT_ASSIGNMENTS_SQL = `
  SELECT ar.role_id, r.name AS role_name, ar.agent_id AS principal_id,
         ar.assigned_at, ar.assigned_by
  FROM agent_role ar
  JOIN role r ON r.tenant_id = ar.tenant_id AND r.id = ar.role_id
  WHERE ar.tenant_id = $1;
`;

const SELECT_USER_ASSIGNMENTS_SQL = `
  SELECT ur.role_id, r.name AS role_name, ur.user_id AS principal_id,
         ur.assigned_at, ur.assigned_by
  FROM user_role ur
  JOIN role r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
  WHERE ur.tenant_id = $1;
`;

/**
 * List role assignments in the caller's tenant for agents and users, including
 * role names, ordered deterministically. Read-only; no secrets are involved.
 */
export async function listRoleAssignments(
  uow: UnitOfWork,
): Promise<RoleAssignmentListing[]> {
  const agentRows = (await uow.client.query(SELECT_AGENT_ASSIGNMENTS_SQL, [
    uow.tenantId,
  ])) as { rows: AssignmentListingRow[] };
  const userRows = (await uow.client.query(SELECT_USER_ASSIGNMENTS_SQL, [
    uow.tenantId,
  ])) as { rows: AssignmentListingRow[] };

  const toListing = (
    row: AssignmentListingRow,
    principalType: 'agent' | 'user',
  ): RoleAssignmentListing => ({
    tenantId: uow.tenantId,
    roleId: row.role_id,
    roleName: row.role_name,
    principalId: row.principal_id,
    principalType,
    assignedAt: row.assigned_at,
    assignedBy: row.assigned_by,
  });

  return [
    ...agentRows.rows.map((row) => toListing(row, 'agent')),
    ...userRows.rows.map((row) => toListing(row, 'user')),
  ].sort(
    (left, right) =>
      left.assignedAt.getTime() - right.assignedAt.getTime() ||
      left.roleId.localeCompare(right.roleId) ||
      left.principalType.localeCompare(right.principalType) ||
      left.principalId.localeCompare(right.principalId),
  );
}

const DELETE_AGENT_ROLE_SQL = `
  DELETE FROM agent_role
  WHERE tenant_id = $1 AND agent_id = $2 AND role_id = $3
  RETURNING role_id;
`;

const DELETE_USER_ROLE_SQL = `
  DELETE FROM user_role
  WHERE tenant_id = $1 AND user_id = $2 AND role_id = $3
  RETURNING role_id;
`;

/**
 * Remove a role assignment from an agent. Removing an absent assignment is
 * idempotent and does not bump the epoch or write another audit entry.
 */
export async function removeRoleFromAgent(
  uow: UnitOfWork,
  input: { readonly agentId: string; readonly roleId: string },
): Promise<boolean> {
  const agentId = assertUuid(input.agentId, 'agentId');
  const roleId = assertUuid(input.roleId, 'roleId');

  const agent = (await uow.client.query(SELECT_AGENT_SQL, [agentId])) as {
    rows: Array<{ id: string }>;
  };
  if (agent.rows[0] === undefined) throw new AgentNotFoundError(agentId);
  await assertRoleExists(uow, roleId);

  const deleted = (await uow.client.query(DELETE_AGENT_ROLE_SQL, [
    uow.tenantId,
    agentId,
    roleId,
  ])) as { rows: Array<{ role_id: string }> };
  if (deleted.rows[0] === undefined) return false;

  await bumpAuthorizationEpoch(uow);
  await audit(uow, {
    actorType: 'system',
    actorId: 'system',
    action: 'agent_role.unassigned',
    resourceType: 'agent_role',
    resourceId: `${agentId}:${roleId}`,
    changedFields: ['agent_id', 'role_id'],
  });
  return true;
}

/**
 * Remove a role assignment from a user. Removing an absent assignment is
 * idempotent and does not bump the epoch or write another audit entry.
 */
export async function removeRoleFromUser(
  uow: UnitOfWork,
  input: { readonly userId: string; readonly roleId: string },
): Promise<boolean> {
  const userId = assertUuid(input.userId, 'userId');
  const roleId = assertUuid(input.roleId, 'roleId');

  const user = (await uow.client.query(SELECT_USER_SQL, [userId])) as {
    rows: Array<{ id: string }>;
  };
  if (user.rows[0] === undefined) throw new UserNotFoundError(userId);
  await assertRoleExists(uow, roleId);

  const deleted = (await uow.client.query(DELETE_USER_ROLE_SQL, [
    uow.tenantId,
    userId,
    roleId,
  ])) as { rows: Array<{ role_id: string }> };
  if (deleted.rows[0] === undefined) return false;

  await bumpAuthorizationEpoch(uow);
  await audit(uow, {
    actorType: 'system',
    actorId: 'system',
    action: 'user_role.unassigned',
    resourceType: 'user_role',
    resourceId: `${userId}:${roleId}`,
    changedFields: ['user_id', 'role_id'],
  });
  return true;
}
