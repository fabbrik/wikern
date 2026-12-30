/** Shared identity input validation helpers (internal). */

export const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export const MAX_NAME_LENGTH = 200;
export const MAX_EMAIL_LENGTH = 320;
const EMAIL_RE = /^[^\s@]+@[^\s@]+$/;
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 1024;

export function normalizeEmail(value: unknown): string {
  if (typeof value !== 'string') throw new InvalidIdentityInputError('email must be a string');
  const normalized = value.trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(normalized)) {
    throw new InvalidIdentityInputError('email must be a well-formed address up to 320 characters');
  }
  return normalized;
}

export interface PasswordValidationOptions {
  /** Enforce the minimum length for new/changed passwords (login accepts legacy short inputs as failures). */
  readonly enforceMinimum?: boolean;
}

export function assertPasswordInput(
  value: unknown,
  options: PasswordValidationOptions = {},
): string {
  const enforceMinimum = options.enforceMinimum !== false;
  if (typeof value !== 'string') throw new InvalidIdentityInputError('password must be a string');
  if (value.length === 0) throw new InvalidIdentityInputError('password must not be empty');
  if (value.length > PASSWORD_MAX_LENGTH) {
    throw new InvalidIdentityInputError(`password exceeds ${PASSWORD_MAX_LENGTH} characters`);
  }
  if (enforceMinimum && value.length < PASSWORD_MIN_LENGTH) {
    throw new InvalidIdentityInputError(
      `password must be at least ${PASSWORD_MIN_LENGTH} characters`,
    );
  }
  if (value.includes('\u0000')) {
    throw new InvalidIdentityInputError('password must not contain NUL characters');
  }
  return value;
}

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
