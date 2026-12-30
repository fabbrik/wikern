/**
 * ADR 0002 / STORY-0005 — agent bearer authentication through the real HTTP
 * surface against Postgres RLS, plus identity lifecycle and CLI provisioning.
 *
 * PREREQUISITE: the stack must be running and migrations applied (including 0013).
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
import { TENANT_HEADER } from '../../apps/api/src/tenant-context.ts';
import { IDEMPOTENCY_HEADER } from '../../apps/api/src/idempotency.ts';
import { MemoryRateLimitStore, setRateLimitStore } from '../../apps/api/src/rate-limit.ts';
import {
  CredentialNotActiveError,
  CredentialNotFoundError,
  InvalidCredentialError,
  InvalidIdentityInputError,
  authenticateCredential,
  createAgent,
  getAuthorizationEpoch,
  hashCredentialSecret,
  issueCredential,
  listAgents,
  listCredentials,
  parseCredentialToken,
  revokeCredential,
  rotateCredential,
} from '../../packages/identity/src/index.ts';
import { loadConfig, withTenant } from '../../packages/shared/src/index.ts';

const runFile = promisify(execFile);
const REPO_ROOT = new URL('../../', import.meta.url).pathname;

const APP_URL = 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern';
const WORKER_URL = 'postgres://wikern_worker:wikern_dev_only@postgres:5432/wikern';

const TENANT_A = '018f3a1c-0000-7000-8000-0000000015aa';
const TENANT_B = '018f3a1c-0000-7000-8000-0000000015bb';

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
  // Bearer credentials are the only accepted auth in this suite.
  ALLOW_HEADER_TENANT: 'false',
};

let app: FastifyInstance;
let pool: pg.Pool;
let worker: pg.Client;

function authHeaders(token?: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...(token !== undefined ? { authorization: `Bearer ${token}` } : {}),
    ...extra,
  };
}

function assertErrorShape(
  body: unknown,
  expectedCode: string,
): asserts body is { code: string; correlationId: string; retryable: boolean } {
  assert.ok(typeof body === 'object' && body !== null);
  const b = body as Record<string, unknown>;
  assert.deepEqual(Object.keys(b).sort(), ['code', 'correlationId', 'retryable']);
  assert.equal(b['code'], expectedCode);
  assert.equal(typeof b['correlationId'], 'string');
  assert.equal(b['retryable'], false);
}

async function cleanup(): Promise<void> {
  for (const tenant of [TENANT_A, TENANT_B]) {
    await worker.query('DELETE FROM outbox WHERE tenant_id = $1;', [tenant]);
    await worker.query('DELETE FROM idempotency_key WHERE tenant_id = $1;', [tenant]);
    await worker.query('DELETE FROM organizations WHERE tenant_id = $1;', [tenant]);
  }
}

async function issueFor(
  tenant: string,
  agentName: string,
  label: string,
  scopes: readonly string[] = ['*'],
  expiresAt?: Date,
): Promise<{ agentId: string; credentialId: string; token: string; scopes: readonly string[] }> {
  return withTenant(pool, tenant, async (uow) => {
    const agent = await createAgent(uow, { name: agentName });
    const issued = await issueCredential(uow, {
      agentId: agent.id,
      label,
      scopes,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    });
    return {
      agentId: agent.id,
      credentialId: issued.credential.id,
      token: issued.token,
      scopes: issued.credential.scopes,
    };
  });
}

before(async () => {
  setRateLimitStore(new MemoryRateLimitStore());
  pool = new pg.Pool({ connectionString: APP_URL, max: 6 });
  worker = new pg.Client({ connectionString: WORKER_URL });
  await worker.connect();
  await cleanup();
  await worker.query(
    `INSERT INTO organizations (id, tenant_id, name)
     VALUES ($1, $1, 'Auth A'), ($2, $2, 'Auth B');`,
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

test('identity package: issue, authenticate, expiry, revocation, and RLS isolation', async () => {
  const issued = await withTenant(pool, TENANT_A, async (uow) => {
    const agent = await createAgent(uow, { name: 'Lifecycle Agent' });
    const credential = await issueCredential(uow, {
      agentId: agent.id,
      label: 'lifecycle',
      scopes: ['wiki.page.read', 'wiki.page.list', 'wiki.page.read'],
    });
    return { agent, credential };
  });
  assert.deepEqual(issued.credential.credential.scopes, ['wiki.page.read', 'wiki.page.list']);

  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        issueCredential(uow, { agentId: issued.agent.id, label: 'empty', scopes: [] }),
      ),
    InvalidIdentityInputError,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        issueCredential(uow, { agentId: issued.agent.id, label: 'bad', scopes: ['Bad Scope'] }),
      ),
    InvalidIdentityInputError,
  );

  const token = issued.credential.token;
  const parts = parseCredentialToken(token);
  assert.ok(parts !== null);
  assert.equal(parts.tenantId, TENANT_A);
  assert.ok(token.startsWith(`wikern_v1_${TENANT_A}_`));

  // Only the digest is stored; plaintext is never a column value.
  const stored = await worker.query<{ token_hash: string }>(
    'SELECT token_hash FROM agent_credential WHERE id = $1;',
    [issued.credential.credential.id],
  );
  assert.equal(stored.rows[0]?.token_hash, hashCredentialSecret(parts.secret));
  assert.notEqual(stored.rows[0]?.token_hash, token);
  assert.ok(!token.includes(stored.rows[0]?.token_hash ?? 'never'));

  const authenticated = await withTenant(pool, TENANT_A, (uow) =>
    authenticateCredential(uow, token),
  );
  assert.deepEqual(authenticated, {
    tenantId: TENANT_A,
    agentId: issued.agent.id,
    credentialId: issued.credential.credential.id,
    scopes: ['wiki.page.read', 'wiki.page.list'],
  });

  // Wrong tenant context sees neither the row nor a valid credential.
  const crossTenantRows = await withTenant(pool, TENANT_B, async (uow) => {
    const r = (await uow.client.query(
      'SELECT id FROM agent_credential WHERE id = $1;',
      [issued.credential.credential.id],
    )) as { rows: unknown[] };
    return r.rows;
  });
  assert.equal(crossTenantRows.length, 0);
  await assert.rejects(
    () => withTenant(pool, TENANT_B, (uow) => authenticateCredential(uow, token)),
    InvalidCredentialError,
  );

  // Expired credentials fail at/after expiry and still work before it.
  const expiresAt = new Date(Date.now() + 60_000);
  const expiring = await withTenant(pool, TENANT_A, async (uow) => {
    const agent = await createAgent(uow, { name: 'Expiring Agent' });
    const credential = await issueCredential(uow, {
      agentId: agent.id,
      label: 'expiring',
      scopes: ['wiki.page.read'],
      expiresAt,
    });
    return credential;
  });
  const beforeExpiry = await withTenant(pool, TENANT_A, (uow) =>
    authenticateCredential(uow, expiring.token, { now: new Date(expiresAt.getTime() - 1) }),
  );
  assert.equal(beforeExpiry.agentId, expiring.credential.agentId);
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        authenticateCredential(uow, expiring.token, { now: expiresAt }),
      ),
    InvalidCredentialError,
  );

  // Revocation is immediate and idempotent (second call returns same timestamp).
  const revokedAt = new Date();
  const revoked = await withTenant(pool, TENANT_A, (uow) =>
    revokeCredential(uow, issued.credential.credential.id, { now: revokedAt }),
  );
  assert.equal(revoked.revokedAt?.toISOString(), revokedAt.toISOString());
  await assert.rejects(
    () => withTenant(pool, TENANT_A, (uow) => authenticateCredential(uow, token)),
    InvalidCredentialError,
  );
  const revokedAgain = await withTenant(pool, TENANT_A, (uow) =>
    revokeCredential(uow, issued.credential.credential.id, { now: new Date(revokedAt.getTime() + 1000) }),
  );
  assert.equal(revokedAgain.revokedAt?.toISOString(), revokedAt.toISOString());

  const auditActions = await worker.query<{ action: string }>(
    `SELECT DISTINCT payload->>'action' AS action
     FROM outbox
     WHERE tenant_id = $1 AND kind = 'audit';`,
    [TENANT_A],
  );
  const actions = new Set(auditActions.rows.map((r) => r.action));
  for (const expected of ['agent.created', 'credential.issued', 'credential.revoked']) {
    assert.ok(actions.has(expected), `missing ${expected}; got ${[...actions].join(', ')}`);
  }
});

test('credential rotation atomically replaces tokens, scopes, metadata, and audit entries', async () => {
  const cliEnv = { ...env, WORKER_DATABASE_URL: WORKER_URL, NODE_ENV: 'test', LOG_LEVEL: 'error' };
  const setup = await withTenant(pool, TENANT_A, async (uow) => {
    const agent = await createAgent(uow, { name: `Rotation Agent ${Date.now()}` });
    const issued = await issueCredential(uow, {
      agentId: agent.id,
      label: 'rotation-old',
      scopes: ['wiki.page.read'],
    });
    return { agent, issued, epoch: await getAuthorizationEpoch(uow) };
  });

  const expiresAt = new Date(Date.now() + 3_600_000);
  const direct = await withTenant(pool, TENANT_A, async (uow) => {
    const rotated = await rotateCredential(uow, setup.issued.credential.id, {
      label: 'rotation-new',
      scopes: ['wiki.page.list', 'wiki.page.list'],
      expiresAt,
    });
    return { rotated, epoch: await getAuthorizationEpoch(uow) };
  });
  const directCredential = direct.rotated.issued.credential;
  assert.equal(direct.rotated.revoked.id, setup.issued.credential.id);
  assert.ok(direct.rotated.revoked.revokedAt instanceof Date);
  assert.notEqual(directCredential.id, setup.issued.credential.id);
  assert.equal(directCredential.agentId, setup.agent.id);
  assert.equal(directCredential.label, 'rotation-new');
  assert.deepEqual(directCredential.scopes, ['wiki.page.list']);
  assert.equal(directCredential.expiresAt?.toISOString(), expiresAt.toISOString());
  assert.equal(direct.epoch, setup.epoch + 2, 'issue and revoke each bump the epoch');

  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        authenticateCredential(uow, setup.issued.token),
      ),
    InvalidCredentialError,
  );
  const authenticated = await withTenant(pool, TENANT_A, (uow) =>
    authenticateCredential(uow, direct.rotated.issued.token),
  );
  assert.deepEqual(authenticated, {
    tenantId: TENANT_A,
    agentId: setup.agent.id,
    credentialId: directCredential.id,
    scopes: ['wiki.page.list'],
  });

  const oldHttp = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(setup.issued.token),
  });
  assert.equal(oldHttp.statusCode, 401);
  assertErrorShape(oldHttp.json(), 'unauthenticated');
  const newHttp = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(direct.rotated.issued.token),
  });
  assert.equal(newHttp.statusCode, 200, newHttp.body);

  // Rotating a revoked credential fails without issuing or bumping the epoch.
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        rotateCredential(uow, setup.issued.credential.id, {
          label: 'rotation-again',
          scopes: ['*'],
        }),
      ),
    CredentialNotActiveError,
  );
  assert.equal(
    await withTenant(pool, TENANT_A, (uow) => getAuthorizationEpoch(uow)),
    direct.epoch,
  );

  // Tenant isolation and validation fail closed before creating anything.
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_B, (uow) =>
        rotateCredential(uow, directCredential.id, { label: 'cross', scopes: ['*'] }),
      ),
    CredentialNotFoundError,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        rotateCredential(uow, '018f3a1c-0000-7000-8000-ffffffffffff', {
          label: 'unknown',
          scopes: ['*'],
        }),
      ),
    CredentialNotFoundError,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        rotateCredential(uow, 'not-a-uuid', { label: 'bad', scopes: ['*'] }),
      ),
    InvalidIdentityInputError,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        rotateCredential(uow, directCredential.id, { label: 'empty', scopes: [] }),
      ),
    InvalidIdentityInputError,
  );
  await assert.rejects(
    () =>
      withTenant(pool, TENANT_A, (uow) =>
        rotateCredential(uow, directCredential.id, {
          label: 'bad-expiry',
          scopes: ['wiki.page.list'],
          expiresAt: new Date('invalid'),
        }),
      ),
    InvalidIdentityInputError,
  );

  const { stdout } = await runFile(
    process.execPath,
    [
      'apps/worker/src/identity-cli.ts',
      'credential:rotate',
      '--tenant',
      TENANT_A,
      '--credential',
      directCredential.id,
      '--label',
      'rotation-cli',
      '--scope',
      'wiki.page.list',
      '--expires-at',
      expiresAt.toISOString(),
    ],
    { cwd: REPO_ROOT, env: cliEnv },
  );
  const rotatedOut = JSON.parse(stdout.trim()) as {
    agentId: string;
    previousCredentialId: string;
    previousRevokedAt: string;
    credentialId: string;
    label: string;
    scopes: string[];
    expiresAt: string;
    authorizationEpoch: number;
    token: string;
  };
  assert.equal(rotatedOut.agentId, setup.agent.id);
  assert.equal(rotatedOut.previousCredentialId, directCredential.id);
  assert.ok(!Number.isNaN(Date.parse(rotatedOut.previousRevokedAt)));
  assert.notEqual(rotatedOut.credentialId, directCredential.id);
  assert.equal(rotatedOut.label, 'rotation-cli');
  assert.deepEqual(rotatedOut.scopes, ['wiki.page.list']);
  assert.equal(rotatedOut.expiresAt, expiresAt.toISOString());
  assert.equal(rotatedOut.authorizationEpoch, direct.epoch + 2);
  assert.match(rotatedOut.token, new RegExp(`^wikern_v1_${TENANT_A}_`));
  assert.ok(!stdout.includes(setup.issued.token));
  assert.ok(!stdout.includes(direct.rotated.issued.token));
  const cliParts = parseCredentialToken(rotatedOut.token);
  assert.ok(cliParts !== null);
  assert.ok(!stdout.includes(hashCredentialSecret(cliParts.secret)));

  const cliOld = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(direct.rotated.issued.token),
  });
  assert.equal(cliOld.statusCode, 401);
  const cliNew = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(rotatedOut.token),
  });
  assert.equal(cliNew.statusCode, 200, cliNew.body);

  const listed = await withTenant(pool, TENANT_A, (uow) => listCredentials(uow));
  const byId = new Map(listed.map((credential) => [credential.id, credential]));
  assert.ok(byId.get(setup.issued.credential.id)?.revokedAt instanceof Date);
  assert.ok(byId.get(directCredential.id)?.revokedAt instanceof Date);
  assert.equal(byId.get(rotatedOut.credentialId)?.revokedAt, null);
  assert.deepEqual(byId.get(rotatedOut.credentialId)?.scopes, ['wiki.page.list']);

  const auditRows = await worker.query<{ action: string; resource: string }>(
    `SELECT payload->>'action' AS action, payload->>'resourceId' AS resource
     FROM outbox
     WHERE tenant_id = $1
       AND kind = 'audit'
       AND payload->>'resourceId' = ANY($2::text[]);`,
    [TENANT_A, [setup.issued.credential.id, directCredential.id, rotatedOut.credentialId]],
  );
  const auditActions = new Set(auditRows.rows.map((row) => `${row.action}:${row.resource}`));
  assert.ok(auditActions.has(`credential.revoked:${setup.issued.credential.id}`));
  assert.ok(auditActions.has(`credential.issued:${directCredential.id}`));
  assert.ok(auditActions.has(`credential.revoked:${directCredential.id}`));
  assert.ok(auditActions.has(`credential.issued:${rotatedOut.credentialId}`));

  const auditPayloads = await worker.query<{ payload: string }>(
    `SELECT payload::text AS payload
     FROM outbox
     WHERE tenant_id = $1 AND kind = 'audit' AND payload->>'resourceId' = $2;`,
    [TENANT_A, rotatedOut.credentialId],
  );
  assert.equal(auditPayloads.rows.length, 1);
  assert.ok(!auditPayloads.rows[0]?.payload.includes(rotatedOut.token));

  await assert.rejects(
    () =>
      runFile(
        process.execPath,
        [
          'apps/worker/src/identity-cli.ts',
          'credential:rotate',
          '--tenant',
          TENANT_A,
          '--credential',
          directCredential.id,
          '--label',
          'rotation-revoked',
          '--scope',
          'wiki.page.list',
        ],
        { cwd: REPO_ROOT, env: cliEnv },
      ),
    /revoked and cannot be rotated/,
  );
});

test('HTTP bearer auth: loop attribution, tenant isolation, invalid/revoked/expired denial', async () => {
  const credentialA = await issueFor(TENANT_A, 'HTTP Agent A', 'http-a');
  const credentialB = await issueFor(TENANT_B, 'HTTP Agent B', 'http-b');

  // Bearer token alone resolves tenant; no tenant header required.
  const ingest = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/wiki/sources`,
    headers: authHeaders(credentialA.token, { [IDEMPOTENCY_HEADER]: 'auth-ingest-1' }),
    payload: { title: 'Auth Deployment', content: 'Bearer auth protects the wiki.' },
  });
  assert.equal(ingest.statusCode, 201, ingest.body);
  const sourceId = (ingest.json() as { source: { id: string } }).source.id;

  const applied = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/wiki/sources/${sourceId}/update`,
    headers: authHeaders(credentialA.token, { [IDEMPOTENCY_HEADER]: 'auth-apply-1' }),
    payload: {},
  });
  assert.equal(applied.statusCode, 201, applied.body);
  const page = (applied.json() as { page: { slug: string; authorId: string; authorType: string } }).page;
  assert.equal(page.authorId, credentialA.agentId, 'wiki writes attribute to the authenticated agent');
  assert.equal(page.authorType, 'agent');

  // Matching tenant header is accepted; conflicting header is rejected.
  const matched = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(credentialA.token, { [TENANT_HEADER]: TENANT_A }),
  });
  assert.equal(matched.statusCode, 200);

  const conflict = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(credentialA.token, { [TENANT_HEADER]: TENANT_B }),
  });
  assert.equal(conflict.statusCode, 401);
  assertErrorShape(conflict.json(), 'unauthenticated');

  // Each tenant sees only its own data.
  const ownOrg = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_A}`,
    headers: authHeaders(credentialA.token),
  });
  assert.equal(ownOrg.statusCode, 200);
  const crossOrg = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_A}`,
    headers: authHeaders(credentialB.token),
  });
  assert.equal(crossOrg.statusCode, 404);
  assertErrorShape(crossOrg.json(), 'not_found');
  const crossPages = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages?limit=500`,
    headers: authHeaders(credentialB.token),
  });
  assert.equal(crossPages.statusCode, 200);
  assert.ok(!(crossPages.json() as { pages: Array<{ slug: string }> }).pages.some((p) => p.slug === page.slug));

  // No credentials at all: header disabled in this suite, bearer required.
  for (const request of [
    { method: 'GET' as const, url: `${API_PREFIX}/wiki/pages`, headers: { [TENANT_HEADER]: TENANT_A } },
    { method: 'GET' as const, url: `${API_PREFIX}/organizations/${TENANT_A}`, headers: {} },
    {
      method: 'POST' as const,
      url: `${API_PREFIX}/wiki/query`,
      headers: { [IDEMPOTENCY_HEADER]: 'no-auth' },
      payload: { query: 'deploy' },
    },
  ]) {
    const res = await app.inject(request);
    assert.equal(res.statusCode, 401, `${request.method} ${request.url}`);
    assertErrorShape(res.json(), 'unauthenticated');
  }

  // Malformed/unknown credentials use the same 401 shape.
  const badTokens = [
    'not-a-token',
    `wikern_v1_${TENANT_A}_${'A'.repeat(43)}`, // valid shape, wrong secret
    `wikern_v1_${TENANT_B}_${'A'.repeat(43)}`,
  ];
  for (const token of badTokens) {
    const res = await app.inject({
      method: 'GET',
      url: `${API_PREFIX}/wiki/pages`,
      headers: authHeaders(token),
    });
    assert.equal(res.statusCode, 401);
    assertErrorShape(res.json(), 'unauthenticated');
  }
  for (const authorization of ['Basic abc', 'Bearer', 'Bearer ', 'Bearer a b']) {
    const res = await app.inject({
      method: 'GET',
      url: `${API_PREFIX}/wiki/pages`,
      headers: { authorization },
    });
    assert.equal(res.statusCode, 401, authorization);
    assertErrorShape(res.json(), 'unauthenticated');
  }

  // Expired credential is denied.
  const expired = await issueFor(
    TENANT_A,
    'Expired Agent',
    'expired',
    ['*'],
    new Date(Date.now() - 60_000),
  );
  const expiredRes = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(expired.token),
  });
  assert.equal(expiredRes.statusCode, 401);
  assertErrorShape(expiredRes.json(), 'unauthenticated');

  // Revoked credential works before revocation, fails immediately after.
  const revocable = await issueFor(TENANT_A, 'Revocable Agent', 'revocable');
  const beforeRevoke = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(revocable.token),
  });
  assert.equal(beforeRevoke.statusCode, 200);
  await withTenant(pool, TENANT_A, (uow) => revokeCredential(uow, revocable.credentialId));
  const afterRevoke = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(revocable.token),
  });
  assert.equal(afterRevoke.statusCode, 401);
  assertErrorShape(afterRevoke.json(), 'unauthenticated');

  // Idempotent write with bearer auth still replays the stored response.
  const payload = { slug: 'auth-discovery', title: 'Auth Discovery', body: 'Written with bearer auth.' };
  const first = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/wiki/discoveries`,
    headers: authHeaders(credentialA.token, { [IDEMPOTENCY_HEADER]: 'auth-discovery-key' }),
    payload,
  });
  const replay = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/wiki/discoveries`,
    headers: authHeaders(credentialA.token, { [IDEMPOTENCY_HEADER]: 'auth-discovery-key' }),
    payload,
  });
  assert.equal(first.statusCode, 201);
  assert.equal(replay.statusCode, 201);
  assert.equal(replay.body, first.body);
});

test('HTTP authorization enforces credential scopes per endpoint action', async () => {
  const limited = await issueFor(TENANT_A, 'Scoped Reader', 'scoped-reader', [
    'wiki.page.list',
    'wiki.page.read',
  ]);

  const allowedRead = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(limited.token),
  });
  assert.equal(allowedRead.statusCode, 200);

  const deniedWrite = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/wiki/sources`,
    headers: authHeaders(limited.token, { [IDEMPOTENCY_HEADER]: 'scoped-write-denied' }),
    payload: { title: 'Denied', content: 'Should not ingest.' },
  });
  assert.equal(deniedWrite.statusCode, 403);
  assertErrorShape(deniedWrite.json(), 'forbidden');

  const deniedOrganization = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_A}`,
    headers: authHeaders(limited.token),
  });
  assert.equal(deniedOrganization.statusCode, 403);
  assertErrorShape(deniedOrganization.json(), 'forbidden');

  // Namespace wildcard allows the wiki namespace but not organizations.
  const wikiWild = await issueFor(TENANT_A, 'Wiki Wildcard', 'wiki-wild', ['wiki.*']);
  const wildcardPages = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(wikiWild.token),
  });
  assert.equal(wildcardPages.statusCode, 200);
  const wildcardQuery = await app.inject({
    method: 'POST',
    url: `${API_PREFIX}/wiki/query`,
    headers: authHeaders(wikiWild.token, { [IDEMPOTENCY_HEADER]: 'wildcard-query' }),
    payload: { query: 'auth' },
  });
  assert.equal(wildcardQuery.statusCode, 200);
  const wildcardOrg = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_A}`,
    headers: authHeaders(wikiWild.token),
  });
  assert.equal(wildcardOrg.statusCode, 403);
  assertErrorShape(wildcardOrg.json(), 'forbidden');

  // Global wildcard allows every action.
  const globalWild = await issueFor(TENANT_A, 'Global Wildcard', 'global-wild', ['*']);
  const globalOrg = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_A}`,
    headers: authHeaders(globalWild.token),
  });
  assert.equal(globalOrg.statusCode, 200);

  // Legacy/empty scopes fail closed even though authentication succeeds.
  const legacy = await issueFor(TENANT_A, 'Legacy Credential', 'legacy', ['wiki.page.list']);
  await worker.query(
    `UPDATE agent_credential SET scopes = '{}' WHERE id = $1 AND tenant_id = $2;`,
    [legacy.credentialId, TENANT_A],
  );
  const legacyRead = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(legacy.token),
  });
  assert.equal(legacyRead.statusCode, 403);
  assertErrorShape(legacyRead.json(), 'forbidden');
});

test('CLI provisioning: issue prints a usable token once, revoke disables it', async () => {
  const cliEnv = {
    ...env,
    WORKER_DATABASE_URL: WORKER_URL,
    NODE_ENV: 'test',
    LOG_LEVEL: 'error',
  };
  const { stdout: issuedStdout } = await runFile(
    process.execPath,
    [
      'apps/worker/src/identity-cli.ts',
      'issue',
      '--tenant',
      TENANT_A,
      '--agent-name',
      'CLI Agent',
      '--label',
      'cli-smoke',
      '--scope',
      'wiki.page.list',
    ],
    { cwd: REPO_ROOT, env: cliEnv },
  );
  const issued = JSON.parse(issuedStdout.trim()) as {
    credentialId: string;
    agentId: string;
    token: string;
    scopes: string[];
  };
  assert.match(issued.token, new RegExp(`^wikern_v1_${TENANT_A}_`));
  assert.deepEqual(issued.scopes, ['wiki.page.list']);
  assert.equal(issued.token.includes('cli-smoke'), false);

  const allowed = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(issued.token),
  });
  assert.equal(allowed.statusCode, 200);
  const deniedScope = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/organizations/${TENANT_A}`,
    headers: authHeaders(issued.token),
  });
  assert.equal(deniedScope.statusCode, 403);
  assertErrorShape(deniedScope.json(), 'forbidden');

  const { stdout: revokedStdout } = await runFile(
    process.execPath,
    [
      'apps/worker/src/identity-cli.ts',
      'revoke',
      '--tenant',
      TENANT_A,
      '--credential',
      issued.credentialId,
    ],
    { cwd: REPO_ROOT, env: cliEnv },
  );
  const revoked = JSON.parse(revokedStdout.trim()) as { credentialId: string; revokedAt: string };
  assert.equal(revoked.credentialId, issued.credentialId);
  assert.ok(!Number.isNaN(Date.parse(revoked.revokedAt)));

  const denied = await app.inject({
    method: 'GET',
    url: `${API_PREFIX}/wiki/pages`,
    headers: authHeaders(issued.token),
  });
  assert.equal(denied.statusCode, 401);
  assertErrorShape(denied.json(), 'unauthenticated');
});


test('identity lists tenant agents and credentials without exposing secrets', async () => {
  const cliEnv = { ...env, WORKER_DATABASE_URL: WORKER_URL };
  const created = await withTenant(pool, TENANT_A, async (uow) => {
    const agent = await createAgent(uow, { name: `Listed Agent ${Date.now()}` });
    const issued = await issueCredential(uow, {
      agentId: agent.id,
      label: 'listed-credential',
      scopes: ['wiki.page.list'],
    });
    return { agent, issued };
  });

  await assert.rejects(
    () =>
      withTenant(pool, TENANT_B, (uow) =>
        issueCredential(uow, { agentId: created.agent.id, label: 'cross-tenant', scopes: ['*'] }),
      ),
    /agent not found/,
  );

  const agentsDirectA = await withTenant(pool, TENANT_A, (uow) => listAgents(uow));
  assert.ok(agentsDirectA.some((agent) => agent.id === created.agent.id));
  const credentialsDirectA = await withTenant(pool, TENANT_A, (uow) => listCredentials(uow));
  const listedCredentialA = credentialsDirectA.find(
    (credential) => credential.id === created.issued.credential.id,
  );
  assert.deepEqual(listedCredentialA?.scopes, ['wiki.page.list']);
  assert.equal(listedCredentialA?.agentId, created.agent.id);
  assert.equal(listedCredentialA?.revokedAt, null);

  const agentsDirectB = await withTenant(pool, TENANT_B, (uow) => listAgents(uow));
  assert.equal(agentsDirectB.some((agent) => agent.id === created.agent.id), false);
  const credentialsDirectB = await withTenant(pool, TENANT_B, (uow) => listCredentials(uow));
  assert.equal(
    credentialsDirectB.some((credential) => credential.id === created.issued.credential.id),
    false,
  );

  const { stdout: agentsStdout } = await runFile(
    process.execPath,
    ['apps/worker/src/identity-cli.ts', 'agent:list', '--tenant', TENANT_A],
    { cwd: REPO_ROOT, env: cliEnv },
  );
  const agentsOut = JSON.parse(agentsStdout.trim()) as {
    tenantId: string;
    agents: Array<Record<string, unknown>>;
  };
  assert.equal(agentsOut.tenantId, TENANT_A);
  const listedAgent = agentsOut.agents.find((agent) => agent['agentId'] === created.agent.id);
  assert.ok(listedAgent !== undefined);
  assert.deepEqual(Object.keys(listedAgent).sort(), ['agentId', 'createdAt', 'name']);
  assert.ok(!agentsStdout.includes(created.issued.token));
  assert.ok(!agentsStdout.includes('token_hash'));

  const { stdout: credentialsStdout } = await runFile(
    process.execPath,
    ['apps/worker/src/identity-cli.ts', 'credential:list', '--tenant', TENANT_A],
    { cwd: REPO_ROOT, env: cliEnv },
  );
  const credentialsOut = JSON.parse(credentialsStdout.trim()) as {
    tenantId: string;
    credentials: Array<Record<string, unknown>>;
  };
  assert.equal(credentialsOut.tenantId, TENANT_A);
  const listedCredential = credentialsOut.credentials.find(
    (credential) => credential['credentialId'] === created.issued.credential.id,
  );
  assert.ok(listedCredential !== undefined);
  assert.deepEqual(Object.keys(listedCredential).sort(), [
    'agentId',
    'createdAt',
    'credentialId',
    'expiresAt',
    'label',
    'revokedAt',
    'scopes',
  ]);
  assert.equal(listedCredential['agentId'], created.agent.id);
  assert.equal(listedCredential['label'], 'listed-credential');
  assert.deepEqual(listedCredential['scopes'], ['wiki.page.list']);
  assert.equal(listedCredential['expiresAt'], null);
  assert.equal(listedCredential['revokedAt'], null);
  assert.ok(!credentialsStdout.includes(created.issued.token));
  const parts = parseCredentialToken(created.issued.token);
  assert.ok(parts !== null);
  assert.ok(!credentialsStdout.includes(hashCredentialSecret(parts.secret)));
  assert.ok(!credentialsStdout.includes('token_hash'));

  const { stdout: tenantBStdout } = await runFile(
    process.execPath,
    ['apps/worker/src/identity-cli.ts', 'credential:list', '--tenant', TENANT_B],
    { cwd: REPO_ROOT, env: cliEnv },
  );
  assert.ok(!tenantBStdout.includes(created.issued.credential.id));
});
