/**
 * Action-scope grammar and matching (ADR 0002 Stage 2, reused by ADR 0003 roles).
 *
 * A scope is `*`, an exact action (`wiki.page.read`), or a namespace wildcard
 * (`wiki.*`). Evaluation is always `any granted scope allows action`; callers
 * combine multiple grants explicitly (for example role grants ∩ credential
 * scopes) rather than flattening wildcard sets into a losing intersection.
 */

import { InvalidIdentityInputError } from './validation.ts';

const SCOPE_RE = /^(?:\*|[a-z][a-z0-9_-]*(?:\.[a-z][a-z0-9_-]*)*(?:\.\*)?)$/;
const MAX_SCOPES = 100;

/**
 * True when any granted scope permits the requested endpoint action.
 * Supports exact actions, global `*`, and namespace wildcards like `wiki.*`.
 */
export function allowsAction(scopes: readonly string[], action: string): boolean {
  return scopes.some(
    (scope) =>
      scope === '*' ||
      scope === action ||
      (scope.endsWith('.*') && action.startsWith(scope.slice(0, -1))),
  );
}

export interface NormalizeScopesOptions {
  /** Roles may be created with zero grants (they then fail closed); credentials may not. */
  readonly allowEmpty?: boolean;
}

export function normalizeScopes(
  scopes: readonly string[],
  options: NormalizeScopesOptions = {},
): string[] {
  const allowEmpty = options.allowEmpty === true;
  if (!Array.isArray(scopes) || (!allowEmpty && scopes.length === 0)) {
    throw new InvalidIdentityInputError('scopes must be a non-empty array');
  }
  if (scopes.length > MAX_SCOPES) {
    throw new InvalidIdentityInputError(`scopes exceeds ${MAX_SCOPES} entries`);
  }
  const normalized: string[] = [];
  for (const scope of scopes) {
    if (typeof scope !== 'string' || !SCOPE_RE.test(scope)) {
      throw new InvalidIdentityInputError(
        'each scope must be "*" or dot-separated lowercase tokens with an optional trailing ".*"',
      );
    }
    if (!normalized.includes(scope)) normalized.push(scope);
  }
  return normalized;
}
