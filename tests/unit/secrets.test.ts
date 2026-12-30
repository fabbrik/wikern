/**
 * NFR-16 — secret handling and rotation without redeployment (Story 1.10).
 *
 * An environment variable cannot be rotated without restarting the process, so
 * env vars alone cannot satisfy NFR-16. The `_FILE` indirection is what makes
 * rotation a file write — which is exactly how Docker secrets, Kubernetes secret
 * volumes and Vault's agent injector deliver rotated values.
 */
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecretError, isRotatable, readSecret, redact, rotationReport } from '../../packages/shared/src/index.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'wikern-secrets-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function secretFile(name: string, contents: string): string {
  const path = join(dir, name);
  writeFileSync(path, contents, 'utf8');
  return path;
}

test('the inline form is read when no file is configured', () => {
  assert.equal(readSecret({ DATABASE_URL: 'postgres://x' }, 'DATABASE_URL'), 'postgres://x');
});

test('the FILE form wins over the inline form', () => {
  // Both are present during a migration to managed secrets, and the managed one
  // is the one that rotates.
  const path = secretFile('db', 'from-the-file');
  const value = readSecret({ DATABASE_URL: 'from-the-env', DATABASE_URL_FILE: path }, 'DATABASE_URL');
  assert.equal(value, 'from-the-file');
});

test('ROTATION: re-reading picks up a new value with no restart', () => {
  // The requirement, demonstrated. This is what an env var cannot do.
  const path = secretFile('db', 'first-credential');
  const env = { DATABASE_URL_FILE: path };
  assert.equal(readSecret(env, 'DATABASE_URL'), 'first-credential');

  writeFileSync(path, 'rotated-credential', 'utf8');
  assert.equal(readSecret(env, 'DATABASE_URL'), 'rotated-credential');
});

test('a trailing newline is stripped', () => {
  // `echo secret > file` adds one, and it is the single most common cause of
  // "the password is right but authentication fails".
  assert.equal(readSecret({ K_FILE: secretFile('k', 'value\n') }, 'K'), 'value');
  assert.equal(readSecret({ K_FILE: secretFile('k2', 'value\r\n') }, 'K'), 'value');
});

test('interior newlines are preserved — a PEM key is one secret', () => {
  const pem = '-----BEGIN KEY-----\nline1\nline2\n-----END KEY-----';
  assert.equal(readSecret({ K_FILE: secretFile('pem', pem + '\n') }, 'K'), pem);
});

test('an unreadable FILE throws rather than falling back to the inline value', () => {
  // Falling back would silently keep using a credential that was rotated away.
  assert.throws(
    () => readSecret({ K: 'stale-inline', K_FILE: join(dir, 'missing') }, 'K'),
    SecretError,
  );
});

test('an EMPTY secret file throws rather than yielding an empty credential', () => {
  assert.throws(() => readSecret({ K_FILE: secretFile('empty', '') }, 'K'), SecretError);
});

test('an unset secret returns undefined so config can report every gap at once', () => {
  assert.equal(readSecret({}, 'K'), undefined);
  assert.equal(readSecret({ K: '' }, 'K'), undefined);
});

test('the error names the PATH but never the contents', () => {
  try {
    readSecret({ K_FILE: join(dir, 'nope') }, 'K');
    assert.fail('should have thrown');
  } catch (error) {
    assert.ok(error instanceof SecretError);
    assert.match(error.message, /nope/);
  }
});

test('rotatability is reported per secret', () => {
  const env = { A_FILE: secretFile('a', 'x'), B: 'inline' };
  assert.equal(isRotatable(env, 'A'), true);
  assert.equal(isRotatable(env, 'B'), false);

  const report = rotationReport(env, ['A', 'B']);
  assert.deepEqual(report.rotatable, ['A']);
  assert.deepEqual(report.static, ['B']);
});

// --- redaction --------------------------------------------------------------

test('a connection URI loses its credentials', () => {
  // The most common way a secret leaks is not a breach, it is an error message.
  const redacted = redact('failed to connect: postgres://wikern_app:hunter2@postgres:5432/wikern');
  assert.ok(!redacted.includes('hunter2'));
  assert.ok(!redacted.includes('wikern_app'));
  assert.match(redacted, /postgres:\/\/\[redacted\]@postgres:5432\/wikern/, 'the host must survive — it is the useful part');
});

test('key=value credential pairs are redacted across common spellings', () => {
  for (const input of [
    'password=hunter2',
    'API_KEY: abc123xyz',
    'client_secret="s3cr3t"',
    'access-key = AKIAIOSFODNN7EXAMPLE',
    'private_key: MIIEvQIBADANBg',
  ]) {
    const redacted = redact(input);
    assert.match(redacted, /\[redacted\]/, input);
    assert.ok(!/hunter2|abc123xyz|s3cr3t|AKIAIOSFODNN7EXAMPLE|MIIEvQIBADANBg/.test(redacted), input);
  }
});

test('a bearer token is redacted', () => {
  const redacted = redact('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc');
  assert.ok(!redacted.includes('eyJhbGciOiJIUzI1NiJ9'));
});

test('redaction leaves ordinary text alone', () => {
  const message = 'retrieval completed for tenant 018f3a1c-0000-7000-8000-00000000aa01 in 42ms';
  assert.equal(redact(message), message);
});

test('a PREFIXED credential name is redacted — client_secret, x-api-key', () => {
  // `\bsecret` does not match inside `client_secret`: an underscore is a word
  // character, so there is no boundary. The first version of redact() missed
  // the most common OAuth credential name for exactly this reason.
  for (const [input, leak] of [
    ['client_secret="s3cr3t"', 's3cr3t'],
    ['x-api-key: abc123xyz', 'abc123xyz'],
    ['GITHUB_ACCESS_TOKEN=ghp_realvalue', 'ghp_realvalue'],
    ['db_password=hunter2', 'hunter2'],
  ] as const) {
    const redacted = redact(input);
    assert.match(redacted, /\[redacted\]/, input);
    assert.ok(!redacted.includes(leak), `${input} still leaked ${leak}`);
  }
});
