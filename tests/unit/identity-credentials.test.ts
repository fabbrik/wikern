/**
 * ADR 0002 credential token helpers — pure format/hash checks (no database).
 *
 * These prove the token shape, tenant binding prefix, and digest stability
 * without duplicating the database-backed lifecycle tests in auth.test.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CREDENTIAL_TOKEN_PREFIX,
  allowsAction,
  formatCredentialToken,
  hashCredentialSecret,
  parseCredentialToken,
} from '../../packages/identity/src/index.ts';

const TENANT = '018f3a1c-0000-7000-8000-000000000123';
const SECRET = 'A'.repeat(43);

test('credential token prefix identifies the project and version', () => {
  assert.equal(CREDENTIAL_TOKEN_PREFIX, 'wikern_v1_');
  const token = formatCredentialToken(TENANT, SECRET);
  assert.ok(token.startsWith(`wikern_v1_${TENANT}_`));
  assert.deepEqual(parseCredentialToken(token), { tenantId: TENANT, secret: SECRET });
});

test('credential token parsing rejects malformed or non-canonical forms', () => {
  assert.equal(parseCredentialToken(''), null);
  assert.equal(parseCredentialToken('Bearer wikern_v1'), null);
  assert.equal(parseCredentialToken(`wikern_v1_${TENANT}_${'A'.repeat(42)}`), null);
  assert.equal(parseCredentialToken(`wikern_v1_${TENANT}_${'A'.repeat(44)}`), null);
  assert.equal(parseCredentialToken(`wikern_v1_${TENANT}_${'!'.repeat(43)}`), null);
  assert.equal(parseCredentialToken(`wikern_v1_${TENANT.toUpperCase()}_${SECRET}`), null);
  assert.equal(parseCredentialToken(`wikern_v1_not-a-uuid_${SECRET}`), null);
  assert.equal(parseCredentialToken(`other_v1_${TENANT}_${SECRET}`), null);
  assert.equal(parseCredentialToken(`wikern_v1_${TENANT}_${SECRET}_extra`), null);
  assert.equal(parseCredentialToken(`wikern_v1_${TENANT}_${SECRET}`.padEnd(201, 'A')), null);
});

test('credential secret hashing is deterministic SHA-256 hex', () => {
  const first = hashCredentialSecret(SECRET);
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(hashCredentialSecret(SECRET), first);
  assert.notEqual(hashCredentialSecret(`${SECRET.slice(0, -1)}B`), first);
});

test('credential scopes match exact actions and namespace/global wildcards', () => {
  assert.equal(allowsAction(['wiki.page.read'], 'wiki.page.read'), true);
  assert.equal(allowsAction(['wiki.page.read'], 'wiki.page.list'), false);
  assert.equal(allowsAction(['wiki.page.*'], 'wiki.page.read'), true);
  assert.equal(allowsAction(['wiki.page.*'], 'wiki.page.history'), true);
  assert.equal(allowsAction(['wiki.page.*'], 'wiki.source.ingest'), false);
  assert.equal(allowsAction(['wiki.*'], 'wiki.source.ingest'), true);
  assert.equal(allowsAction(['wiki.*'], 'organization.read'), false);
  assert.equal(allowsAction(['*'], 'organization.read'), true);
  assert.equal(allowsAction([], 'wiki.page.read'), false);
  assert.equal(allowsAction(['organization.*'], 'organization.create'), true);
});
