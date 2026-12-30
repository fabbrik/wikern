/**
 * ADR 0004 user authentication helpers and auth route contract (no database).
 *
 * Covers opaque session token shape/parsing, scrypt password hashing and
 * fail-closed verification, input normalization, and the login/logout contract
 * dimensions (public login with `not-required` idempotency, authenticated
 * user-session logout). Database-backed session lifecycle, RLS, role changes,
 * and CLI provisioning live in tests/integration/user-auth.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { buildServer, API_PREFIX } from '../../apps/api/src/server.ts';
import { registerAuthRoutes, loginEndpoint, logoutEndpoint } from '../../apps/api/src/routes/auth.ts';
import { BUCKET_LIMITS, MemoryRateLimitStore, setRateLimitStore } from '../../apps/api/src/rate-limit.ts';
import { loadConfig } from '../../packages/shared/src/index.ts';
import {
  InvalidIdentityInputError,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USER_SESSION_TOKEN_PREFIX,
  USER_SESSION_TTL_SECONDS,
  assertPasswordInput,
  formatUserSessionToken,
  hashUserPassword,
  hashUserSessionSecret,
  normalizeEmail,
  parseUserSessionToken,
  verifyUserPassword,
} from '../../packages/identity/src/index.ts';

const TENANT = '018f3a1c-0000-7000-8000-000000000901';
const SECRET = 'A'.repeat(43);

test('user session token has the tenant-bound wikern_usr_v1 shape', () => {
  assert.equal(USER_SESSION_TOKEN_PREFIX, 'wikern_usr_v1_');
  assert.equal(USER_SESSION_TTL_SECONDS, 12 * 60 * 60);
  const token = formatUserSessionToken(TENANT, SECRET);
  assert.ok(token.startsWith(`wikern_usr_v1_${TENANT}_`));
  assert.deepEqual(parseUserSessionToken(token), { tenantId: TENANT, secret: SECRET });
});

test('user session token parsing rejects malformed, wrong-prefix, or non-canonical forms', () => {
  assert.equal(parseUserSessionToken(''), null);
  assert.equal(parseUserSessionToken(`wikern_v1_${TENANT}_${SECRET}`), null);
  assert.equal(parseUserSessionToken(`wikern_usr_v1_${TENANT}_${'A'.repeat(42)}`), null);
  assert.equal(parseUserSessionToken(`wikern_usr_v1_${TENANT}_${'A'.repeat(44)}`), null);
  assert.equal(parseUserSessionToken(`wikern_usr_v1_${TENANT}_${'!'.repeat(43)}`), null);
  assert.equal(parseUserSessionToken(`wikern_usr_v1_${TENANT.toUpperCase()}_${SECRET}`), null);
  assert.equal(parseUserSessionToken(`wikern_usr_v1_not-a-uuid_${SECRET}`), null);
  assert.equal(parseUserSessionToken(`wikern_usr_v1_${TENANT}_${SECRET}_extra`), null);
  assert.equal(parseUserSessionToken(`wikern_usr_v1_${TENANT}_${SECRET}`.padEnd(257, 'A')), null);
  assert.equal(parseUserSessionToken(`wikern_usr_v1_${TENANT}_`), null);
});

test('user session secret hashing is deterministic SHA-256 hex', () => {
  const digest = hashUserSessionSecret(SECRET);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(hashUserSessionSecret(SECRET), digest);
  assert.notEqual(hashUserSessionSecret('B'.repeat(43)), digest);
});

test('scrypt password hashes encode parameters/salt and verify with timing-safe equality', async () => {
  const pass = 'correct horse battery staple';
  const hash = await hashUserPassword(pass);
  assert.match(hash, /^scrypt\$16384\$8\$1\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
  assert.notEqual(hash, await hashUserPassword(pass), 'each hash uses a fresh random salt');

  assert.equal(await verifyUserPassword(pass, hash), true);
  assert.equal(await verifyUserPassword('incorrect horse battery staple', hash), false);
  assert.equal(await verifyUserPassword('', hash), false);
  assert.equal(await verifyUserPassword(pass, 'not-a-hash'), false);
  assert.equal(await verifyUserPassword(pass, `scrypt$1$8$1$c2FsdA$aGFzaA`), false);
  assert.equal(await verifyUserPassword(pass, `scrypt$16384$8$1$!!$!!`), false);
  const tamperedLast = hash.endsWith('A') ? 'B' : 'A';
  assert.equal(await verifyUserPassword(pass, `${hash.slice(0, -1)}${tamperedLast}`), false);
  assert.equal(await verifyUserPassword(pass, null), false);
  assert.equal(await verifyUserPassword('x'.repeat(PASSWORD_MAX_LENGTH + 1), hash), false);
});

test('email normalization is trim/lowercase and password validation enforces bounds', () => {
  assert.equal(normalizeEmail('  Alice@Example.COM '), 'alice@example.com');
  for (const bad of ['', 'no-at', 'a b@example.com', 'a@b c', 'a@', 123, null, undefined]) {
    assert.throws(() => normalizeEmail(bad), InvalidIdentityInputError, String(bad));
  }
  assert.throws(() => normalizeEmail(`${'a'.repeat(321)}@example.com`), InvalidIdentityInputError);

  assert.equal(PASSWORD_MIN_LENGTH, 12);
  assert.equal(PASSWORD_MAX_LENGTH, 1024);
  const minPass = 'x'.repeat(PASSWORD_MIN_LENGTH);
  assert.equal(assertPasswordInput(minPass), minPass);
  assert.throws(() => assertPasswordInput('short'), InvalidIdentityInputError);
  assert.equal(assertPasswordInput('short', { enforceMinimum: false }), 'short');
  assert.throws(
    () => assertPasswordInput('x'.repeat(PASSWORD_MAX_LENGTH + 1)),
    InvalidIdentityInputError,
  );
  assert.throws(() => assertPasswordInput('contains\u0000nul'), InvalidIdentityInputError);
  assert.throws(() => assertPasswordInput(''), InvalidIdentityInputError);
  assert.throws(() => assertPasswordInput(null), InvalidIdentityInputError);
});

test('login/logout contracts declare the ADR 0004 modes and schemas', () => {
  assert.equal(loginEndpoint.method, 'POST');
  assert.equal(loginEndpoint.path, '/auth/login');
  assert.equal(loginEndpoint.auth, 'public');
  assert.equal(loginEndpoint.authorization, 'none');
  assert.equal(loginEndpoint.idempotency, 'not-required');
  assert.deepEqual(loginEndpoint.rateLimit, { bucket: 'auth', cost: 1 });
  assert.equal(loginEndpoint.auditBehavior, 'none');
  assert.ok(loginEndpoint.response[200] !== undefined);

  assert.equal(logoutEndpoint.method, 'POST');
  assert.equal(logoutEndpoint.path, '/auth/logout');
  assert.equal(logoutEndpoint.auth, 'session');
  assert.equal(logoutEndpoint.authorization, 'authenticated');
  assert.equal(logoutEndpoint.idempotency, 'natural');
  assert.deepEqual(logoutEndpoint.rateLimit, { bucket: 'write', cost: 1 });
  assert.equal(logoutEndpoint.auditBehavior, 'none');
  assert.ok(logoutEndpoint.response[204] !== undefined);

  assert.ok(BUCKET_LIMITS.auth !== undefined);
  assert.ok(BUCKET_LIMITS.auth.limit > 0 && BUCKET_LIMITS.auth.limit <= 20);
});

test('auth routes expose generated docs, validation errors, and 401 without a configured pool', async () => {
  const env = {
    NODE_ENV: 'test',
    LOG_LEVEL: 'error',
    DATABASE_URL: 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern',
    VALKEY_URL: 'redis://valkey:6379',
    OBJECT_STORAGE_ENDPOINT: 'http://minio:9000',
    OBJECT_STORAGE_BUCKET: 'wikern-attachments',
    OBJECT_STORAGE_ACCESS_KEY_ID: 'wikern_dev',
    OBJECT_STORAGE_SECRET_ACCESS_KEY: 'wikern_dev_only',
    PORT: '3001',
    ALLOW_HEADER_TENANT: 'false',
  };
  setRateLimitStore(new MemoryRateLimitStore());
  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 1 });
  const app = await buildServer(loadConfig('api', env));
  registerAuthRoutes(app, pool);
  await app.ready();
  try {
    const spec = (await app.inject({ method: 'GET', url: `${API_PREFIX}/openapi.json` })).json() as {
      paths: Record<string, Record<string, unknown>>;
    };
    assert.ok(spec.paths['/auth/login']?.post !== undefined);
    assert.ok(spec.paths['/auth/logout']?.post !== undefined);
    assert.match(JSON.stringify(spec.paths['/auth/login']), /tenantId/);
    assert.match(JSON.stringify(spec.paths['/auth/login']), /expiresAt/);

    const invalid = await app.inject({
      method: 'POST',
      url: `${API_PREFIX}/auth/login`,
      payload: { tenantId: TENANT, email: 'alice@example.com' },
    });
    assert.equal(invalid.statusCode, 400);
    assert.equal((invalid.json() as { code: string }).code, 'invalid_request');

    const unauthenticated = await app.inject({
      method: 'POST',
      url: `${API_PREFIX}/auth/logout`,
    });
    assert.equal(unauthenticated.statusCode, 401);
    assert.deepEqual(
      Object.keys(unauthenticated.json() as Record<string, unknown>).sort(),
      ['code', 'correlationId', 'retryable'],
    );
    assert.equal((unauthenticated.json() as { code: string }).code, 'unauthenticated');
  } finally {
    await app.close();
    await pool.end();
  }
});

test('login needs no idempotency key and uses a uniform 401 for unknown credentials', async () => {
  const env = {
    NODE_ENV: 'test',
    LOG_LEVEL: 'error',
    DATABASE_URL: 'postgres://wikern_app:wikern_dev_only@postgres:5432/wikern',
    VALKEY_URL: 'redis://valkey:6379',
    OBJECT_STORAGE_ENDPOINT: 'http://minio:9000',
    OBJECT_STORAGE_BUCKET: 'wikern-attachments',
    OBJECT_STORAGE_ACCESS_KEY_ID: 'wikern_dev',
    OBJECT_STORAGE_SECRET_ACCESS_KEY: 'wikern_dev_only',
    PORT: '3001',
    ALLOW_HEADER_TENANT: 'false',
  };
  const queries: string[] = [];
  const valuesSeen: unknown[][] = [];
  const fakeClient = {
    async query(sql: string, values?: readonly unknown[]) {
      queries.push(sql);
      valuesSeen.push([...(values ?? [])]);
      return { rows: [] };
    },
    release() {},
  };
  const fakePool = {
    connect: async () => fakeClient,
    idleCount: 0,
    totalCount: 0,
  };

  setRateLimitStore(new MemoryRateLimitStore());
  const app = await buildServer(loadConfig('api', env));
  registerAuthRoutes(app, fakePool as unknown as pg.Pool);
  await app.ready();
  try {
    // Schema-valid UUID that is not a valid RFC 4122 version/variant must still
    // be a standard 400 instead of a 500 from tenant context validation.
    const invalidTenant = await app.inject({
      method: 'POST',
      url: `${API_PREFIX}/auth/login`,
      payload: {
        tenantId: '00000000-0000-0000-0000-000000000000',
        email: 'alice@example.com',
        password: ['never', 'issued', 'password'].join('-'),
      },
    });
    assert.equal(invalidTenant.statusCode, 400, invalidTenant.body);
    assert.equal((invalidTenant.json() as { code: string }).code, 'invalid_request');
    assert.equal(queries.length, 0);

    const response = await app.inject({
      method: 'POST',
      url: `${API_PREFIX}/auth/login`,
      headers: { 'x-wikern-tenant-id': TENANT },
      payload: {
        tenantId: TENANT.toUpperCase(),
        email: 'Unknown@Example.COM',
        password: ['never', 'issued', 'password'].join('-'),
      },
    });
    assert.equal(response.statusCode, 401, response.body);
    const body = response.json() as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ['code', 'correlationId', 'retryable']);
    assert.equal(body['code'], 'unauthenticated');
    assert.equal(body['retryable'], false);
    assert.ok(queries.every((sql) => !sql.includes('idempotency_key')));
    const select = valuesSeen.find((_, index) => queries[index]?.includes('FROM app_user') === true);
    assert.deepEqual(select, [TENANT, 'unknown@example.com']);
  } finally {
    await app.close();
  }
});
