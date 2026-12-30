/**
 * Story 1.6 — the header tenant stand-in must be impossible in production.
 *
 * Accepting a tenant from a header is a complete authorization bypass: any caller
 * could name any tenant. It exists only until authentication lands in Story 2.3,
 * so the guard is a startup refusal rather than a comment.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, ConfigError } from '../../packages/shared/src/config.ts';

const base = {
  LOG_LEVEL: 'error',
  DATABASE_URL: 'postgres://wikern_app:pw@localhost:5432/wikern',
  VALKEY_URL: 'redis://localhost:6379',
  OBJECT_STORAGE_ENDPOINT: 'http://localhost:9000',
  OBJECT_STORAGE_BUCKET: 'b',
  OBJECT_STORAGE_ACCESS_KEY_ID: 'k',
  OBJECT_STORAGE_SECRET_ACCESS_KEY: 's',
};

test('defaults to false — the bypass is opt-in, never implicit', () => {
  assert.equal(loadConfig('api', { ...base, NODE_ENV: 'development' }).allowHeaderTenant, false);
});

test('may be enabled in development', () => {
  const c = loadConfig('api', { ...base, NODE_ENV: 'development', ALLOW_HEADER_TENANT: 'true' });
  assert.equal(c.allowHeaderTenant, true);
});

test('PRODUCTION with the stand-in enabled REFUSES to start', () => {
  try {
    loadConfig('api', { ...base, NODE_ENV: 'production', ALLOW_HEADER_TENANT: 'true' });
    assert.fail('expected ConfigError');
  } catch (error) {
    assert.ok(error instanceof ConfigError);
    assert.ok(error.problems.some((p) => p.includes('ALLOW_HEADER_TENANT')));
    assert.match(error.message, /authorization bypass/);
  }
});

test('production without it starts normally', () => {
  assert.equal(loadConfig('api', { ...base, NODE_ENV: 'production' }).allowHeaderTenant, false);
});

test('only the exact string "true" enables it', () => {
  for (const value of ['TRUE', '1', 'yes', '']) {
    assert.equal(
      loadConfig('api', { ...base, NODE_ENV: 'development', ALLOW_HEADER_TENANT: value }).allowHeaderTenant,
      false,
      `"${value}" must not enable the bypass`,
    );
  }
});
