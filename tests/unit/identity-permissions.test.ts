/**
 * ADR 0003 effective permission semantics (no database).
 *
 * Pins the pure decision rules:
 * - agents with no role assignments keep credential-scope behavior;
 * - agents with role assignments require both role-union and credential scopes;
 * - users use role grants only;
 * - empty grants fail closed; wildcards are evaluated, not flattened.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateAgentPermission,
  evaluateUserPermission,
} from '../../packages/identity/src/index.ts';

test('agent without role assignments uses credential scopes only', () => {
  const base = { hasRoleAssignments: false, roleScopes: [] as string[] };
  assert.equal(evaluateAgentPermission({ ...base, credentialScopes: ['wiki.page.read'] }, 'wiki.page.read'), true);
  assert.equal(evaluateAgentPermission({ ...base, credentialScopes: ['wiki.page.read'] }, 'wiki.page.list'), false);
  assert.equal(evaluateAgentPermission({ ...base, credentialScopes: ['wiki.*'] }, 'wiki.source.ingest'), true);
  assert.equal(evaluateAgentPermission({ ...base, credentialScopes: ['*'] }, 'organization.read'), true);
  assert.equal(evaluateAgentPermission({ ...base, credentialScopes: [] }, 'wiki.page.read'), false);
  // Legacy/no-role agents do not consult role scopes.
  assert.equal(
    evaluateAgentPermission(
      { hasRoleAssignments: false, roleScopes: ['*'], credentialScopes: ['wiki.page.read'] },
      'wiki.page.list',
    ),
    false,
  );
});

test('agent with role assignments requires the intersection of role and credential scopes', () => {
  const shell = (roleScopes: readonly string[], credentialScopes: readonly string[]) =>
    evaluateAgentPermission(
      { hasRoleAssignments: true, roleScopes, credentialScopes },
      'wiki.page.read',
    );

  assert.equal(shell(['wiki.page.read'], ['wiki.page.read']), true);
  assert.equal(shell(['wiki.*'], ['wiki.page.read']), true, 'role wildcard + narrow credential');
  assert.equal(shell(['wiki.page.read'], ['*']), true, 'specific role + global credential');
  assert.equal(shell(['*'], ['*']), true);

  assert.equal(shell(['wiki.page.list'], ['wiki.*']), false, 'role lacks action despite credential');
  assert.equal(shell(['wiki.*'], ['wiki.page.list']), false, 'credential caps role grant');
  assert.equal(
    shell(['organization.*'], ['*']),
    false,
    'wildcards on different namespaces do not intersect',
  );
  assert.equal(shell([], ['*']), false, 'grant-empty role fails closed');
  assert.equal(shell(['*'], []), false, 'empty credential scopes fail closed');
  assert.equal(shell([], []), false);
});

test('user permission uses the union of role scopes and fails closed with none', () => {
  assert.equal(evaluateUserPermission(['wiki.page.read'], 'wiki.page.read'), true);
  assert.equal(evaluateUserPermission(['wiki.*'], 'wiki.source.apply'), true);
  assert.equal(evaluateUserPermission(['*'], 'organization.read'), true);
  assert.equal(evaluateUserPermission(['wiki.page.read', 'organization.read'], 'organization.read'), true);
  assert.equal(evaluateUserPermission(['wiki.page.read'], 'wiki.page.list'), false);
  assert.equal(evaluateUserPermission([] as string[], 'wiki.page.read'), false);
});
