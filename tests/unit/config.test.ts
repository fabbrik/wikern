/**
 * Story 1.1 AC3 — invalid configuration must refuse to start with a NAMED error.
 * Story 1.1 Dev Notes — AD-6: the RLS-bypassing credential must be unreachable
 * from request paths.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, ConfigError } from '../../packages/shared/src/config.ts';

const valid = {
  NODE_ENV: 'development',
  LOG_LEVEL: 'debug',
  DATABASE_URL: 'postgres://wikern_app:pw@localhost:5432/wikern',
  VALKEY_URL: 'redis://localhost:6379',
  OBJECT_STORAGE_ENDPOINT: 'http://localhost:9000',
  OBJECT_STORAGE_BUCKET: 'wikern-attachments',
  OBJECT_STORAGE_ACCESS_KEY_ID: 'k',
  OBJECT_STORAGE_SECRET_ACCESS_KEY: 's',
  PORT: '3001',
};

test('valid api configuration loads', () => {
  const config = loadConfig('api', valid);
  assert.equal(config.role, 'api');
  assert.equal(config.port, 3001);
  assert.equal(config.workerDatabaseUrl, undefined);
});

test('missing required value names the offending key', () => {
  const { DATABASE_URL: _omitted, ...withoutDb } = valid;
  assert.throws(
    () => loadConfig('api', withoutDb),
    (error: unknown) => {
      assert.ok(error instanceof ConfigError);
      assert.ok(error.problems.some((p) => p.includes('DATABASE_URL')));
      return true;
    },
  );
});

test('every problem is reported at once, not just the first', () => {
  try {
    loadConfig('api', { ...valid, DATABASE_URL: '', VALKEY_URL: '', OBJECT_STORAGE_BUCKET: '' });
    assert.fail('expected ConfigError');
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    assert.equal(error.problems.length, 3);
  }
});

test('malformed URL is rejected and the credential is not echoed back', () => {
  try {
    loadConfig('api', { ...valid, DATABASE_URL: 'postgres://user:supersecret@' });
    assert.fail('expected ConfigError');
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    assert.ok(!error.message.includes('supersecret'), 'credential must be redacted in the error');
  }
});

test('wrong protocol is rejected', () => {
  assert.throws(() => loadConfig('api', { ...valid, DATABASE_URL: 'mysql://localhost:3306/wikern' }), ConfigError);
});

test('out-of-range port is rejected', () => {
  assert.throws(() => loadConfig('api', { ...valid, PORT: '99999' }), ConfigError);
});

test('invalid enum value is rejected', () => {
  assert.throws(() => loadConfig('api', { ...valid, LOG_LEVEL: 'verbose' }), ConfigError);
});

// --- AD-6 -----------------------------------------------------------------

test('AD-6: api process is REFUSED the RLS-bypassing credential', () => {
  try {
    loadConfig('api', { ...valid, WORKER_DATABASE_URL: 'postgres://wikern_worker:pw@localhost:5432/wikern' });
    assert.fail('expected ConfigError — an api process must not hold the worker credential');
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    assert.ok(error.problems.some((p) => p.includes('WORKER_DATABASE_URL')));
  }
});

test('AD-6: web process is REFUSED the RLS-bypassing credential', () => {
  assert.throws(
    () => loadConfig('web', { ...valid, WORKER_DATABASE_URL: 'postgres://wikern_worker:pw@localhost:5432/wikern' }),
    ConfigError,
  );
});

test('AD-6: worker requires the RLS-bypassing credential', () => {
  assert.throws(() => loadConfig('worker', valid), ConfigError);
});

test('AD-6: worker credential must DIFFER from the request-path credential', () => {
  try {
    loadConfig('worker', { ...valid, WORKER_DATABASE_URL: valid.DATABASE_URL });
    assert.fail('expected ConfigError — the two roles must be genuinely distinct');
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    assert.ok(error.problems.some((p) => p.includes('AD-6')));
  }
});

test('AD-6: worker with two distinct credentials loads', () => {
  const config = loadConfig('worker', {
    ...valid,
    WORKER_DATABASE_URL: 'postgres://wikern_worker:pw@localhost:5432/wikern',
  });
  assert.equal(config.workerDatabaseUrl, 'postgres://wikern_worker:pw@localhost:5432/wikern');
  assert.notEqual(config.workerDatabaseUrl, config.databaseUrl);
});

test('config object is frozen', () => {
  const config = loadConfig('api', valid);
  assert.throws(() => {
    (config as { port: number }).port = 1;
  }, TypeError);
});

// --- MCP agent credential (STORY-0007) -------------------------------------

test('mcp exposes WIKERN_AGENT_TOKEN and ignores whitespace-only values', () => {
  const token = `wikern_v1_${'018f3a1c-0000-7000-8000-000000000123'}_${'A'.repeat(43)}`;
  assert.equal(loadConfig('mcp', { ...valid, WIKERN_AGENT_TOKEN: token }).agentToken, token);
  assert.equal(loadConfig('mcp', { ...valid, WIKERN_AGENT_TOKEN: '   ' }).agentToken, undefined);
  assert.equal(loadConfig('mcp', valid).agentToken, undefined);
});

test('non-mcp roles never expose WIKERN_AGENT_TOKEN', () => {
  const token = `wikern_v1_${'018f3a1c-0000-7000-8000-000000000123'}_${'A'.repeat(43)}`;
  for (const role of ['api', 'web'] as const) {
    assert.equal(loadConfig(role, { ...valid, WIKERN_AGENT_TOKEN: token }).agentToken, undefined);
  }
  assert.equal(
    loadConfig('worker', {
      ...valid,
      WORKER_DATABASE_URL: 'postgres://wikern_worker:pw@localhost:5432/wikern',
      WIKERN_AGENT_TOKEN: token,
    }).agentToken,
    undefined,
  );
});

test('mcp production refuses the dev header-tenant stand-in', () => {
  assert.throws(
    () => loadConfig('mcp', { ...valid, NODE_ENV: 'production', ALLOW_HEADER_TENANT: 'true' }),
    ConfigError,
  );
});
