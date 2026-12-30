/** Shared identity input validation helpers (internal). */

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const MAX_NAME_LENGTH = 200;

export function assertNonEmptyText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') throw new InvalidIdentityInputError(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new InvalidIdentityInputError(`${field} must not be empty`);
  if (value.length > maxLength) {
    throw new InvalidIdentityInputError(`${field} exceeds ${maxLength} characters`);
  }
  return value;
}

export function assertUuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) {
    throw new InvalidIdentityInputError(`${field} must be a well-formed UUID`);
  }
  return value;
}

export class InvalidIdentityInputError extends Error {
  readonly code = 'invalid_identity_input' as const;

  constructor(message: string) {
    super(message);
    this.name = 'InvalidIdentityInputError';
  }
}
