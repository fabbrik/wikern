/**
 * ADR 0003 / STORY-0008 — users, roles, assignments, effective permission
 * resolution, epoch bumping, RLS isolation, CLI provisioning, and HTTP
 * enforcement through the real API and Postgres.
 *
 * PREREQUISITE: the stack must be running and migrations applied (including 0015).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildServer, API_PREFIX } from '../../apps/api/src/server.ts';
import { registerOrganizationRoutes } from '../../apps/api/src/routes/organizations.ts';
import { registerWikiRoutes } from '../../apps/api/src/routes/wiki.ts';
import { IDEMPOTENCY_HEADER } from '../../apps/api/src/idempotency.ts';
import { MemoryRateLimitStore, setRateLimitStore } from '../../apps/api/src/rate-limit.ts';
import {
  InvalidIdentityInputError,
  InvalidCredentialError,
  RoleInUseError,
  RoleNameConflictError,
  authenticateCredential,
  RoleNotFoundError,
  UserNotFoundError,
  assignRoleToAgent,
  assignRoleToUser,
  createAgent,
  createRole,
  createUser,
  createUserSession,
  deleteRole,
  getAuthorizationEpoch,
  issueCredential,
  listRoleAssignments,
  listRoles,
  listUsers,
  removeRoleFromAgent,
  removeRoleFromUser,
  resolveEffectivePermissionSet,
  setRoleScopes,
  setUserPassword,
} from '../../packages/identity/src/index.ts';
import { loadConfig, withTenant } from '../../packages/shared/src/index.ts';

const runFile = promisify(execFile);
const REPO_ROOT = new URL('../../', import.meta.url).pathname;

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';

const TENANT_A = '018f3a1c-0000-7000-8000-0000000018aa';
const TENANT_B = '018f3a1c-0000-7000-8000-0000000018bb';

const env = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'error',
  DATABASE_URL: APP_URL,
  VALKEY_URL: 'redis://valkey:6379',
  OBJECT_STORAGE_ENDPOINT: 'http://minio:9000',
  OBJECT_STORAGE_BUCKET: 'wikern-attachments',
  OBJECT_STORAGE_ACCESS_KEY_ID: 'wikern_dev',
  OBJECT_STORAGE_SECRET_ACCESS_KEY: 'wikern_dev_only',
  PORT: '3001',
  ALLOW_HEADER_TENANT: 'false',
};

const cliEnv = { ...env, WORKER_DATABASE_URL: WORKER_URL };

let app: FastifyInstance;
let pool: pg.Pool;
let worker: pg.Client;

function authHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${token}`, ...extra };
}

async function cleanup(): Promise<void> {
  for (const tenant of [TENANT_A, TENANT_B]) {
    await worker.query('DELETE FROM outbox WHERE tenant_id = $1;', [tenant]);
    await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [tenant]);
    await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [tenant]);
  }
}

async function runCli(args: readonly string[]): Promise<Record<string, unknown>> {
  const { stdout } = await runFile(process.execPath, ['apps/worker/src/identity-cli.ts', ...args], {
    cwd: REPO_ROOT,
    env: cliEnv,
  });
  return JSON.parse(stdout.trim()) as Record<string, unknown>;
}

before(async () => {
  setRateLimitStore(new MemoryRateLimitStore());
  pool = new pg.Pool({ connectionString: APP_URL, max: 6 });
  worker = new pg.Client({ connectionString: WORKER_URL });
  await worker.connect();
  await cleanup();
  await worker.query(
    `INSERT INTO organizations (id, tenant_id, name)
     VALUES ($1, $1, 'Roles A'), ($2, $2, 'Roles B');`,
    [TENANT_A, TENANT_B],
  );
  app = await buildServer(loadConfig('api', env));
  registerOrganizationRoutes(app, pool);
  registerWikiRoutes(app, pool);
  await app.ready();
});

after(async () => {
  await cleanup();
  await app.close();
  await pool.end();
  await worker.end();
});

test('identity roles/users: mutations bump epoch, resolve effective permissions, and audit', async () => {
  const result = await withTenant(pool, TENANT_A, async (uow) => {
    const startEpoch = await getAuthorizationEpoch(uow);

    const user = await createUser(uow, { name: 'Alice Reader' });
    const epochAfterUser = await getAuthorizationEpoch(uow);
    const users = await listUsers(uow);

    const reader = await createRole(uow, {
      name: 'reader',
      scopes: ['wiki.page.read', 'wiki.page.list', 'wiki.page.read'],
    });
    const epochAfterRole = await getAuthorizationEpoch(uow);

    const emptyRole = await createRole(uow, { name: 'empty', scopes: [] });
    const epochAfterEmptyRole = await getAuthorizationEpoch(uow);
    const roles = await listRoles(uow);

    await setRoleScopes(uow, emptyRole.id, ['wiki.page.read']);
    const epochAfterSetScopes = await getAuthorizationEpoch(uow);

    const agent = await createAgent(uow, { name: 'Role Agent' });
    const epochAfterAgent = await getAuthorizationEpoch(uow);
    const issued = await issueCredential(uow, {
      agentId: agent.id,
      label: 'role-agent',
      scopes: ['wiki.*'],
    });
    const epochAfterCredential = await getAuthorizationEpoch(uow);

    const assignment = await assignRoleToAgent(uow, { agentId: agent.id, roleId: reader.id });
    const epochAfterAgentAssign = await getAuthorizationEpoch(uow);
    const reassignment = await assignRoleToAgent(uow, { agentId: agent.id, roleId: reader.id });
    const epochAfterAgentReassign = await getAuthorizationEpoch(uow);

    const userAssignment = await assignRoleToUser(uow, { userId: user.id, roleId: reader.id });
    const epochAfterUserAssign = await getAuthorizationEpoch(uow);
    const userReassignment = await assignRoleToUser(uow, { userId: user.id, roleId: reader.id });
    const epochAfterUserReassign = await getAuthorizationEpoch(uow);

    const noRoleAgent = await createAgent(uow, { name: 'No Role Agent' });
    const noRoleCredential = await issueCredential(uow, {
      agentId: noRoleAgent.id,
      label: 'no-role',
      scopes: ['wiki.page.read'],
    });

    const agentPermissions = await resolveEffectivePermissionSet(uow, {
      kind: 'agent',
      agentId: agent.id,
      credentialId: issued.credential.id,
      credentialScopes: issued.credential.scopes,
    });
    const noRolePermissions = await resolveEffectivePermissionSet(uow, {
      kind: 'agent',
      agentId: noRoleAgent.id,
      credentialId: noRoleCredential.credential.id,
      credentialScopes: noRoleCredential.credential.scopes,
    });
    const userPermissions = await resolveEffectivePermissionSet(uow, {
      kind: 'user',
      userId: user.id,
    });

    const userWithoutRole = await createUser(uow, { name: 'Bob No Role' });
    const unassignedUserPermissions = await resolveEffectivePermissionSet(uow, {
      kind: 'user',
      userId: userWithoutRole.id,
    });

    return {
      startEpoch,
      epochAfterUser,
      epochAfterRole,
      epochAfterEmptyRole,
      epochAfterSetScopes,
      epochAfterAgent,
      epochAfterCredential,
      epochAfterAgentAssign,
      epochAfterAgentReassign,
      epochAfterUserAssign,
      epochAfterUserReassign,
      user,
      users,
      reader,
      emptyRole,
      roles,
      agent,
      issued,
      assignment,
      reassignment,
      userAssignment,
      userReassignment,
      agentPermissions,
      noRolePermissions,
      userPermissions,
      unassignedUserPermissions,
    };
  });

  // Epoch only advances on permission-affecting mutations, and idempotent
  // re-assignments do not bump it.
  assert.equal(result.epochAfterUser, result.startEpoch, 'creating a user alone is not a grant');
  assert.equal(result.epochAfterRole, result.startEpoch + 1);
  assert.equal(result.epochAfterEmptyRole, result.epochAfterRole + 1);
  assert.equal(result.epochAfterSetScopes, result.epochAfterEmptyRole + 1);
  assert.equal(result.epochAfterAgent, result.epochAfterSetScopes, 'creating an agent alone is not a grant');
  assert.equal(result.epochAfterCredential, result.epochAfterAgent + 1);
  assert.equal(result.epochAfterAgentAssign, result.epochAfterCredential + 1);
  assert.equal(result.epochAfterAgentReassign, result.epochAfterAgentAssign);
  assert.equal(result.epochAfterUserAssign, result.epochAfterAgentReassign + 1);
  assert.equal(result.epochAfterUserReassign, result.epochAfterUserAssign);
  assert.equal(
    result.assignment.assignedAt.getTime(),
    result.reassignment.assignedAt.getTime(),
    're-assignment is idempotent and returns the original row',
  );
  assert.equal(
    result.userAssignment.assignedAt.getTime(),
    result.userReassignment.assignedAt.getTime(),
  );

  // Scopes are validated and deduplicated; list operations return current rows.
  assert.deepEqual(result.reader.scopes, ['wiki.page.read', 'wiki.page.list']);
  assert.equal(result.users.some((u) => u.id === result.user.id && u.name === 'Alice Reader'), true);
  const listedEmpty = result.roles.find((r) => r.id === result.emptyRole.id);
  assert.deepEqual(listedEmpty?.scopes, [], 'listRoles reflects the pre-set state');

  // Agent with a role: role union ∩ credential scopes.
  assert.equal(result.agentPermissions.principalType, 'agent');
  assert.equal(result.agentPermissions.credentialId, result.issued.credential.id);
  assert.deepEqual(result.agentPermissions.roleIds, [result.reader.id]);
  assert.equal(result.agentPermissions.allows('wiki.page.read'), true);
  assert.equal(result.agentPermissions.allows('wiki.page.list'), true);
  assert.equal(result.agentPermissions.allows('wiki.source.ingest'), false, 'role caps credential');
  assert.equal(result.agentPermissions.authorizationEpoch > 0, true);

  // Agent without roles: legacy credential-scope behavior.
  assert.deepEqual(result.noRolePermissions.roleIds, []);
  assert.equal(result.noRolePermissions.allows('wiki.page.read'), true);
  assert.equal(result.noRolePermissions.allows('wiki.page.list'), false);

  // User permissions use role grants only and fail closed with no roles.
  assert.equal(result.userPermissions.principalType, 'user');
  assert.equal(result.userPermissions.credentialId, null);
  assert.equal(result.userPermissions.allows('wiki.page.read'), true);
  assert.equal(result.userPermissions.allows('wiki.page.list'), true);
  assert.equal(result.userPermissions.allows('wiki.source.ingest'), false);
  assert.equal(result.unassignedUserPermissions.allows('wiki.page.read'), false);

  const audit = await worker.query<{ action: string }>(
    `SELECT DISTINCT payload->>'action' AS action
     FROM outbox
     WHERE tenant_id = $1 AND kind = 'audit';`,
    [TENANT_A],
  );
  const actions = new Set(audit.rows.map((row) => row.action));
  for (const expected of [
    'user.created',
    'role.created',
    'role.scopes_updated',
    'agent.created',
    'credential.issued',
    'agent_role.assigned',
    'user_role.assigned',
  ]) {
    assert.ok(actions.has(expected), `missing audit action ${expected}; got ${[...actions].join(', ')}`);
  }
});

test('identity rejects invalid scope names and duplicate role names', async () => {
  await withTenant(pool, TENANT_A, (uow) =>
    createRole(uow, { name: 'invalid-scope-role', scopes: ['wiki.page.read'] }),
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        createRole(uow, { name: 'invalid-scope-role', scopes: ['Bad Scope'] }),
      ),
    InvalidIdentityInputError,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        createRole(uow, { name: 'invalid-scope-role', scopes: ['wiki.*'] }),
      ),
    RoleNameConflictError,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        setRoleScopes(uow, '018f3a1c-0000-7000-8000-00000000ffff', ['wiki.*']),
      ),
    RoleNotFoundError,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        resolveEffectivePermissionSet(uow, {
          kind: 'user',
          userId: '018f3a1c-0000-7000-8000-00000000ffff',
        }),
      ),
    UserNotFoundError,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        assignRoleToAgent(uow, {
          agentId: '018f3a1c-0000-7000-8000-00000000ffff',
          roleId: '018f3a1c-0000-7000-8000-00000000eeee',
        }),
      ),
    /agent not found/,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        removeRoleFromUser(uow, {
          userId: '018f3a1c-0000-7000-8000-00000000ffff',
          roleId: '018f3a1c-0000-7000-8000-00000000eeee',
        }),
      ),
    UserNotFoundError,
  );
});

test('roles, users, assignments, and epochs are tenant-isolated by RLS', async () => {
  const seeded = await withTenant(pool, TENANT_A, async (uow) => {
    const user = await createUser(uow, { name: 'Isolated User' });
    const role = await createRole(uow, { name: 'isolated-role', scopes: ['wiki.*'] });
    const agent = await createAgent(uow, { name: 'Isolated Agent' });
    const issued = await issueCredential(uow, {
      agentId: agent.id,
      label: 'isolated',
      scopes: ['wiki.*'],
    });
    await assignRoleToAgent(uow, { agentId: agent.id, roleId: role.id });
    await assignRoleToUser(uow, { userId: user.id, roleId: role.id });
    return { user, role, agent, issued };
  });

  const crossTenant = await withTenant(pool, TENANT_B, async (uow) => {
    const counts: Record<string, number> = {};
    const queries: ReadonlyArray<readonly [string, string]> = [
      ['app_user', 'SELECT count(*)::int AS n FROM app_user;'],
      ['role', 'SELECT count(*)::int AS n FROM role;'],
      ['role_scope', 'SELECT count(*)::int AS n FROM role_scope;'],
      ['agent_role', 'SELECT count(*)::int AS n FROM agent_role;'],
      ['user_role', 'SELECT count(*)::int AS n FROM user_role;'],
      ['authorization_epoch', 'SELECT count(*)::int AS n FROM authorization_epoch;'],
    ];
    for (const [table, query] of queries) {
      const result = (await uow.client.query(query)) as { rows: Array<{ n: number }> };
      counts[table] = result.rows[0]?.n ?? -1;
    }
    return counts;
  });
  for (const [table, count] of Object.entries(crossTenant)) {
    assert.equal(count, 0, `tenant B must not see tenant A rows in ${table}`);
  }

  await assert.rejects(
    () =>
      withTenant(pool, TENANT_B, (uow) =>
        resolveEffectivePermissionSet(uow, { kind: 'user', userId: seeded.user.id }),
      ),
    UserNotFoundError,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_B, (uow) =>
        resolveEffectivePermissionSet(uow, {
          kind: 'agent',
          agentId: seeded.agent.id,
          credentialId: seeded.issued.credential.id,
          credentialScopes: seeded.issued.credential.scopes,
        }),
      ),
    /agent not found/,
    'tenant B cannot resolve tenant A agent permissions',
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_B, (uow) =>
        authenticateCredential(uow, seeded.issued.token),
      ),
    InvalidCredentialError,
    'tenant B cannot authenticate tenant A credential',
  );

  const rls = await worker.query<{
    relname: string;
    relrowsecurity: boolean;
    relforcerowsecurity: boolean;
  }>(
    `SELECT relname, relrowsecurity, relforcerowsecurity
     FROM pg_class
     WHERE relname = ANY($1::text[]);`,
    [['app_user', 'role', 'role_scope', 'agent_role', 'user_role', 'authorization_epoch']],
  );
  assert.equal(rls.rows.length, 6);
  for (const row of rls.rows) {
    assert.equal(row.relrowsecurity, true, `${row.relname} must enable RLS`);
    assert.equal(row.relforcerowsecurity, true, `${row.relname} must force RLS`);
  }

  const policies = await worker.query<{ tablename: string; policyname: string; qual: string }>(
    `SELECT tablename, policyname, qual
     FROM pg_policies
     WHERE tablename = ANY($1::text[]);`,
    [['app_user', 'role', 'role_scope', 'agent_role', 'user_role', 'authorization_epoch']],
  );
  assert.equal(policies.rows.length, 6);
  for (const row of policies.rows) {
    assert.equal(row.policyname, 'tenant_isolation');
    assert.match(row.qual, /tenant_id/);
    assert.ok(!row.qual.includes('role_id'), 'RLS must stay tenant-only (AD-5)');
  }
});

test('CLI role/user/assign commands and HTTP enforce role ∩ credential permissions', async () => {
  const userOut = await runCli(['user:create', '--tenant', TENANT_A, '--name', 'CLI User']);
  const userId = userOut['userId'] as string;
  assert.match(userId, /^[0-9a-f-]{36}$/);

  const roleOut = await runCli([
    'role:create',
    '--tenant',
    TENANT_A,
    '--name',
    'cli-reader',
    '--scope',
    'wiki.page.read,wiki.page.list',
  ]);
  const roleId = roleOut['roleId'] as string;
  assert.deepEqual(roleOut['scopes'], ['wiki.page.read', 'wiki.page.list']);
  assert.equal(typeof roleOut['authorizationEpoch'], 'number');

  const userAssignOut = await runCli([
    'role:assign',
    '--tenant',
    TENANT_A,
    '--role',
    roleId,
    '--user-id',
    userId,
  ]);
  assert.equal(userAssignOut['userId'], userId);
  assert.equal(userAssignOut['roleId'], roleId);

  // The user resolution seam sees the CLI-provisioned role and grant.
  const userPermissions = await withTenant(pool, TENANT_A, (uow) =>
    resolveEffectivePermissionSet(uow, { kind: 'user', userId }),
  );
  assert.equal(userPermissions.allows('wiki.page.read'), true);
  assert.equal(userPermissions.allows('wiki.source.ingest'), false);

  const issuedOut = await runCli([
    'issue',
    '--tenant',
    TENANT_A,
    '--agent-name',
    'CLI Role Agent',
    '--label',
    'cli-role-agent',
    '--scope',
    'wiki.*',
  ]);
  const agentId = issuedOut['agentId'] as string;
  const token = issuedOut['token'] as string;
  const assignOut = await runCli([
    'role:assign',
    '--tenant',
    TENANT_A,
    '--role',
    roleId,
    '--agent-id',
    agentId,
  ]);
  assert.equal(assignOut['agentId'], agentId);
  assert.equal(assignOut['roleId'], roleId);

  // Role grants read/list; credential is wiki.*; write is denied by the role.
  const allowedRead = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(token),
  });
  assert.equal(allowedRead.statusCode, 200, allowedRead.body);
  const deniedWrite = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/wiki/sources`,
    headers: authHeaders(token, { [IDEMPOTENCY_HEADER]: 'role-write-denied' }),
    payload: { title: 'Denied by role', content: 'Role lacks wiki.source.ingest.' },
  });
  assert.equal(deniedWrite.statusCode, 403);
  assert.equal((deniedWrite.json() as { code: string }).code, 'forbidden');
  const deniedOrg = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_A}`,
    headers: authHeaders(token),
  });
  assert.equal(deniedOrg.statusCode, 403);

  // Role scope update applies on the next request without reissuing the token.
  await withTenant(pool, TENANT_A, (uow) =>
    setRoleScopes(uow, roleId, ['wiki.page.read', 'wiki.page.list', 'wiki.source.ingest']),
  );
  const allowedWrite = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/wiki/sources`,
    headers: authHeaders(token, { [IDEMPOTENCY_HEADER]: 'role-write-allowed' }),
    payload: { title: 'Allowed after role update', content: 'Role now grants ingest.' },
  });
  assert.equal(allowedWrite.statusCode, 201, allowedWrite.body);

  // Credential scopes cap the role: role has wiki.* but credential is read-only.
  const limitedIssued = await runCli([
    'issue',
    '--tenant',
    TENANT_A,
    '--agent-name',
    'CLI Limited Agent',
    '--label',
    'cli-limited-agent',
    '--scope',
    'wiki.page.read,wiki.page.list',
  ]);
  const wildcardRole = await runCli([
    'role:create',
    '--tenant',
    TENANT_A,
    '--name',
    'cli-wildcard',
    '--scope',
    'wiki.*',
  ]);
  await runCli([
    'role:assign',
    '--tenant',
    TENANT_A,
    '--role',
    wildcardRole['roleId'] as string,
    '--agent-id',
    limitedIssued['agentId'] as string,
  ]);
  const limitedToken = limitedIssued['token'] as string;
  const limitedRead = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(limitedToken),
  });
  assert.equal(limitedRead.statusCode, 200, limitedRead.body);
  const limitedWrite = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/wiki/sources`,
    headers: authHeaders(limitedToken, { [IDEMPOTENCY_HEADER]: 'limited-credential-write' }),
    payload: { title: 'Denied by credential', content: 'Credential lacks write scope.' },
  });
  assert.equal(limitedWrite.statusCode, 403);
  assert.equal((limitedWrite.json() as { code: string }).code, 'forbidden');

  // CLI rejects invalid scope grammar and conflicting assignment targets.
  await assert.rejects(
    () =>
      runCli([
        'role:create',
        '--tenant',
        TENANT_A,
        '--name',
        'cli-bad',
        '--scope',
        'Bad Scope',
      ]),
    /invalid_identity_input|scope must be/,
  );
  await assert.rejects(
    () =>
      runCli([
        'role:assign',
        '--tenant',
        TENANT_A,
        '--role',
        roleId,
        '--agent-id',
        agentId,
        '--user-id',
        userId,
      ]),
    /provide exactly one of --agent-id or --user-id/,
  );
});

test('CLI role lifecycle updates scopes, unassigns roles, lists users/roles, and revokes access', async () => {
  const loginUser = await withTenant(pool, TENANT_A, async (uow) => {
    const user = await createUser(uow, {
      name: 'Lifecycle Login User',
      email: 'lifecycle-login@example.com',
    });
    await setUserPassword(uow, user.id, 'lifecycle horse battery staple');
    const session = await createUserSession(uow, user.id);
    return { user, token: session.token };
  });
  const createdUser = await runCli([
    'user:create',
    '--tenant',
    TENANT_A,
    '--name',
    'Lifecycle CLI User',
  ]);
  const cliUserId = createdUser['userId'] as string;

  const roleOut = await runCli([
    'role:create',
    '--tenant',
    TENANT_A,
    '--name',
    'cli-lifecycle-role',
    '--scope',
    'wiki.page.list',
  ]);
  const roleId = roleOut['roleId'] as string;
  const epochAfterRole = roleOut['authorizationEpoch'] as number;

  const assignOut = await runCli([
    'role:assign',
    '--tenant',
    TENANT_A,
    '--role',
    roleId,
    '--user-id',
    loginUser.user.id,
  ]);
  assert.equal(assignOut['authorizationEpoch'], epochAfterRole + 1);

  const allowedBefore = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(loginUser.token),
  });
  assert.equal(allowedBefore.statusCode, 200, allowedBefore.body);

  const narrowed = await runCli([
    'role:set-scopes',
    '--tenant',
    TENANT_A,
    '--role',
    roleId,
    '--scope',
    'wiki.page.read',
  ]);
  assert.deepEqual(narrowed['scopes'], ['wiki.page.read']);
  assert.equal(narrowed['authorizationEpoch'], (assignOut['authorizationEpoch'] as number) + 1);

  const deniedAfterNarrow = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(loginUser.token),
  });
  assert.equal(deniedAfterNarrow.statusCode, 403);
  assert.equal((deniedAfterNarrow.json() as { code: string }).code, 'forbidden');

  const restored = await runCli([
    'role:set-scopes',
    '--tenant',
    TENANT_A,
    '--role',
    roleId,
    '--scope',
    'wiki.page.list,wiki.page.list',
  ]);
  assert.deepEqual(restored['scopes'], ['wiki.page.list']);
  assert.equal(restored['authorizationEpoch'], (narrowed['authorizationEpoch'] as number) + 1);

  const allowedAfterRestore = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(loginUser.token),
  });
  assert.equal(allowedAfterRestore.statusCode, 200, allowedAfterRestore.body);

  const listedRoles = await runCli(['role:list', '--tenant', TENANT_A]);
  const listedRole = (listedRoles['roles'] as Array<Record<string, unknown>>).find(
    (role) => role['roleId'] === roleId,
  );
  assert.deepEqual(listedRole?.['scopes'], ['wiki.page.list']);
  assert.equal(typeof listedRole?.['createdAt'], 'string');
  assert.equal(listedRoles['authorizationEpoch'], restored['authorizationEpoch']);

  const listedUsers = await runCli(['user:list', '--tenant', TENANT_A]);
  const users = listedUsers['users'] as Array<Record<string, unknown>>;
  const listedLoginUser = users.find((user) => user['userId'] === loginUser.user.id);
  assert.equal(listedLoginUser?.['email'], 'lifecycle-login@example.com');
  assert.deepEqual(Object.keys(listedLoginUser ?? {}).sort(), [
    'createdAt',
    'email',
    'name',
    'userId',
  ]);
  assert.equal(users.some((user) => user['userId'] === cliUserId), true);
  assert.ok(!JSON.stringify(listedUsers).includes('scrypt$'));
  assert.ok(!JSON.stringify(listedUsers).includes(loginUser.token));

  const unassigned = await runCli([
    'role:unassign',
    '--tenant',
    TENANT_A,
    '--role',
    roleId,
    '--user-id',
    loginUser.user.id,
  ]);
  assert.equal(unassigned['removed'], true);
  assert.equal(unassigned['authorizationEpoch'], (restored['authorizationEpoch'] as number) + 1);

  const deniedAfterUnassign = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(loginUser.token),
  });
  assert.equal(deniedAfterUnassign.statusCode, 403);

  const repeatedUnassign = await runCli([
    'role:unassign',
    '--tenant',
    TENANT_A,
    '--role',
    roleId,
    '--user-id',
    loginUser.user.id,
  ]);
  assert.equal(repeatedUnassign['removed'], false);
  assert.equal(repeatedUnassign['authorizationEpoch'], unassigned['authorizationEpoch']);

  const unassignAudit = await worker.query<{ count: number }>(
    `SELECT count(*)::int AS count
     FROM outbox
     WHERE tenant_id = $1
       AND kind = 'audit'
       AND payload->>'action' = 'user_role.unassigned'
       AND payload->>'resourceId' = $2;`,
    [TENANT_A, `${loginUser.user.id}:${roleId}`],
  );
  assert.equal(unassignAudit.rows[0]?.count, 1);

  const agentCase = await withTenant(pool, TENANT_A, async (uow) => {
    const agent = await createAgent(uow, { name: 'Lifecycle Agent' });
    const issued = await issueCredential(uow, {
      agentId: agent.id,
      label: 'lifecycle-agent',
      scopes: ['wiki.page.list'],
    });
    const agentRole = await createRole(uow, {
      name: 'cli-lifecycle-agent-role',
      scopes: ['wiki.page.list'],
    });
    await assignRoleToAgent(uow, { agentId: agent.id, roleId: agentRole.id });
    const before = await resolveEffectivePermissionSet(uow, {
      kind: 'agent',
      agentId: agent.id,
      credentialId: issued.credential.id,
      credentialScopes: issued.credential.scopes,
    });
    const epochBeforeRemove = await getAuthorizationEpoch(uow);
    const removed = await removeRoleFromAgent(uow, { agentId: agent.id, roleId: agentRole.id });
    const epochAfterRemove = await getAuthorizationEpoch(uow);
    const repeated = await removeRoleFromAgent(uow, { agentId: agent.id, roleId: agentRole.id });
    const epochAfterRepeat = await getAuthorizationEpoch(uow);
    const after = await resolveEffectivePermissionSet(uow, {
      kind: 'agent',
      agentId: agent.id,
      credentialId: issued.credential.id,
      credentialScopes: issued.credential.scopes,
    });
    return {
      roleId: agentRole.id,
      before,
      after,
      removed,
      repeated,
      epochBeforeRemove,
      epochAfterRemove,
      epochAfterRepeat,
    };
  });
  assert.deepEqual(agentCase.before.roleIds, [agentCase.roleId]);
  assert.equal(agentCase.removed, true);
  assert.equal(agentCase.repeated, false);
  assert.equal(agentCase.epochAfterRemove, agentCase.epochBeforeRemove + 1);
  assert.equal(agentCase.epochAfterRepeat, agentCase.epochAfterRemove);
  assert.deepEqual(agentCase.after.roleIds, []);
  assert.equal(
    agentCase.after.allows('wiki.page.list'),
    true,
    'no-role agent falls back to credential scopes per ADR 0003',
  );
});


test('role assignment listing exposes agent and user grants and is tenant-isolated', async () => {
  const setup = await withTenant(pool, TENANT_A, async (uow) => {
    const role = await createRole(uow, {
      name: `assignment-listing-${Date.now()}`,
      scopes: ['wiki.page.list'],
    });
    const agent = await createAgent(uow, { name: 'Assigned Listing Agent' });
    const user = await createUser(uow, { name: 'Assigned Listing User' });
    await assignRoleToAgent(uow, { agentId: agent.id, roleId: role.id });
    await assignRoleToUser(uow, { userId: user.id, roleId: role.id });
    return { role, agent, user };
  });
  const tenantB = await withTenant(pool, TENANT_B, async (uow) => {
    const role = await createRole(uow, {
      name: `assignment-listing-b-${Date.now()}`,
      scopes: ['wiki.page.list'],
    });
    const agent = await createAgent(uow, { name: 'Tenant B Listing Agent' });
    await assignRoleToAgent(uow, { agentId: agent.id, roleId: role.id });
    return { role, agent };
  });

  const assignmentsA = await withTenant(pool, TENANT_A, (uow) => listRoleAssignments(uow));
  const agentAssignment = assignmentsA.find(
    (assignment) =>
      assignment.roleId === setup.role.id &&
      assignment.principalType === 'agent' &&
      assignment.principalId === setup.agent.id,
  );
  const userAssignment = assignmentsA.find(
    (assignment) =>
      assignment.roleId === setup.role.id &&
      assignment.principalType === 'user' &&
      assignment.principalId === setup.user.id,
  );
  assert.ok(agentAssignment !== undefined);
  assert.equal(agentAssignment.roleName, setup.role.name);
  assert.equal(agentAssignment.tenantId, TENANT_A);
  assert.equal(agentAssignment.assignedBy, 'system');
  assert.ok(agentAssignment.assignedAt instanceof Date);
  assert.ok(userAssignment !== undefined);
  assert.equal(userAssignment.roleName, setup.role.name);
  assert.equal(assignmentsA.some((assignment) => assignment.roleId === tenantB.role.id), false);

  const assignmentsB = await withTenant(pool, TENANT_B, (uow) => listRoleAssignments(uow));
  assert.ok(
    assignmentsB.some(
      (assignment) =>
        assignment.roleId === tenantB.role.id &&
        assignment.principalType === 'agent' &&
        assignment.principalId === tenantB.agent.id,
    ),
  );
  assert.equal(assignmentsB.some((assignment) => assignment.roleId === setup.role.id), false);

  const cliOut = await runCli(['role:assignment:list', '--tenant', TENANT_A]);
  assert.equal(cliOut['tenantId'], TENANT_A);
  assert.equal(typeof cliOut['authorizationEpoch'], 'number');
  const listed = cliOut['assignments'] as Array<Record<string, unknown>>;
  const listedAgent = listed.find(
    (assignment) =>
      assignment['roleId'] === setup.role.id &&
      assignment['principalType'] === 'agent' &&
      assignment['principalId'] === setup.agent.id,
  );
  assert.ok(listedAgent !== undefined);
  assert.deepEqual(Object.keys(listedAgent).sort(), [
    'assignedAt',
    'assignedBy',
    'principalId',
    'principalType',
    'roleId',
    'roleName',
  ]);
  assert.equal(listedAgent['roleName'], setup.role.name);
  assert.ok(!Number.isNaN(Date.parse(String(listedAgent['assignedAt']))));
  assert.ok(
    listed.some(
      (assignment) =>
        assignment['roleId'] === setup.role.id &&
        assignment['principalType'] === 'user' &&
        assignment['principalId'] === setup.user.id,
    ),
  );
  assert.ok(!JSON.stringify(cliOut).includes(tenantB.role.id));

  const removed = await runCli([
    'role:unassign',
    '--tenant',
    TENANT_A,
    '--role',
    setup.role.id,
    '--user-id',
    setup.user.id,
  ]);
  assert.equal(removed['removed'], true);
  const afterRemove = await runCli(['role:assignment:list', '--tenant', TENANT_A]);
  const afterListed = afterRemove['assignments'] as Array<Record<string, unknown>>;
  assert.equal(
    afterListed.some(
      (assignment) =>
        assignment['roleId'] === setup.role.id &&
        assignment['principalType'] === 'user' &&
        assignment['principalId'] === setup.user.id,
    ),
    false,
  );
  assert.ok(
    afterListed.some(
      (assignment) =>
        assignment['roleId'] === setup.role.id &&
        assignment['principalType'] === 'agent' &&
        assignment['principalId'] === setup.agent.id,
    ),
  );
});

test('role deletion refuses assigned roles and deletes unassigned roles idempotently via CLI', async () => {
  const suffix = Date.now();
  const setup = await withTenant(pool, TENANT_A, async (uow) => {
    const assignedRole = await createRole(uow, {
      name: `delete-assigned-${suffix}`,
      scopes: ['wiki.page.list'],
    });
    const unassignedRole = await createRole(uow, {
      name: `delete-unassigned-${suffix}`,
      scopes: ['wiki.page.read'],
    });
    const agent = await createAgent(uow, { name: `Delete Role Agent ${suffix}` });
    const user = await createUser(uow, { name: `Delete Role User ${suffix}` });
    await assignRoleToAgent(uow, { agentId: agent.id, roleId: assignedRole.id });
    await assignRoleToUser(uow, { userId: user.id, roleId: assignedRole.id });
    return {
      assignedRole,
      unassignedRole,
      agent,
      user,
      epoch: await getAuthorizationEpoch(uow),
    };
  });

  await assert.rejects(
    () => withTenant(pool, TENANT_A, (uow) => deleteRole(uow, setup.assignedRole.id)),
    (error: unknown) => {
      assert.ok(error instanceof RoleInUseError);
      assert.equal(error.agentAssignments, 1);
      assert.equal(error.userAssignments, 1);
      return true;
    },
  );
  await assert.rejects(
    () => withTenant(pool, TENANT_A, (uow) => deleteRole(uow, 'not-a-uuid')),
    InvalidIdentityInputError,
  );

  const afterRefusal = await withTenant(pool, TENANT_A, async (uow) => ({
    roles: await listRoles(uow),
    assignments: await listRoleAssignments(uow),
    epoch: await getAuthorizationEpoch(uow),
  }));
  assert.ok(afterRefusal.roles.some((role) => role.id === setup.assignedRole.id));
  assert.ok(
    afterRefusal.assignments.some(
      (assignment) => assignment.roleId === setup.assignedRole.id,
    ),
  );
  assert.equal(afterRefusal.epoch, setup.epoch);

  const crossTenant = await withTenant(pool, TENANT_B, async (uow) => {
    const epochBefore = await getAuthorizationEpoch(uow);
    const deleted = await deleteRole(uow, setup.assignedRole.id);
    return { deleted, epochAfter: await getAuthorizationEpoch(uow), epochBefore };
  });
  assert.equal(crossTenant.deleted, false);
  assert.equal(crossTenant.epochAfter, crossTenant.epochBefore);
  await assert.rejects(
    () =>
      runCli([
        'role:delete',
        '--tenant',
        TENANT_A,
        '--role',
        setup.assignedRole.id,
      ]),
    /still assigned and cannot be deleted/,
  );
  assert.equal(
    await withTenant(pool, TENANT_A, (uow) => getAuthorizationEpoch(uow)),
    setup.epoch,
  );

  const deleted = await runCli([
    'role:delete',
    '--tenant',
    TENANT_A,
    '--role',
    setup.unassignedRole.id,
  ]);
  assert.equal(deleted['tenantId'], TENANT_A);
  assert.equal(deleted['roleId'], setup.unassignedRole.id);
  assert.equal(deleted['deleted'], true);
  assert.equal(deleted['authorizationEpoch'], setup.epoch + 1);

  const deletedAgain = await runCli([
    'role:delete',
    '--tenant',
    TENANT_A,
    '--role',
    setup.unassignedRole.id,
  ]);
  assert.equal(deletedAgain['deleted'], false);
  assert.equal(deletedAgain['authorizationEpoch'], deleted['authorizationEpoch']);

  const remainingRoles = await withTenant(pool, TENANT_A, (uow) => listRoles(uow));
  assert.equal(remainingRoles.some((role) => role.id === setup.unassignedRole.id), false);
  const roleDeleteAudit = await worker.query<{ count: number }>(
    `SELECT count(*)::int AS count
     FROM outbox
     WHERE tenant_id = $1
       AND kind = 'audit'
       AND payload->>'action' = 'role.deleted'
       AND payload->>'resourceId' = $2;`,
    [TENANT_A, setup.unassignedRole.id],
  );
  assert.equal(roleDeleteAudit.rows[0]?.count, 1);

  // Reusing the deleted role's name is allowed.
  const recreated = await runCli([
    'role:create',
    '--tenant',
    TENANT_A,
    '--name',
    setup.unassignedRole.name,
    '--scope',
    'wiki.page.read',
  ]);
  assert.notEqual(recreated['roleId'], setup.unassignedRole.id);

  // Unassign both principals, then delete the formerly assigned role.
  await runCli([
    'role:unassign',
    '--tenant',
    TENANT_A,
    '--role',
    setup.assignedRole.id,
    '--agent-id',
    setup.agent.id,
  ]);
  await runCli([
    'role:unassign',
    '--tenant',
    TENANT_A,
    '--role',
    setup.assignedRole.id,
    '--user-id',
    setup.user.id,
  ]);
  const deletedAssigned = await runCli([
    'role:delete',
    '--tenant',
    TENANT_A,
    '--role',
    setup.assignedRole.id,
  ]);
  assert.equal(deletedAssigned['deleted'], true);
  const finalState = await withTenant(pool, TENANT_A, async (uow) => ({
    roles: await listRoles(uow),
    assignments: await listRoleAssignments(uow),
  }));
  assert.equal(finalState.roles.some((role) => role.id === setup.assignedRole.id), false);
  assert.equal(
    finalState.assignments.some((assignment) => assignment.roleId === setup.assignedRole.id),
    false,
  );
});
