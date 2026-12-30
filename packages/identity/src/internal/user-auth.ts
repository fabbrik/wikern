/**
 * User password authentication and opaque sessions (ADR 0004).
 *
 * Passwords are admin-provisioned and stored as self-describing scrypt hashes
 * (`scrypt$N$r$p$salt$hash`) using Node's built-in crypto. Session tokens use
 * the same tenant-bound opaque shape as agent credentials:
 * `wikern_usr_v1_<tenant-uuid>_<43-char base64url secret>`. The visible tenant
 * id opens `withTenant` before lookup; only the SHA-256 digest of the secret is
 * stored. Sessions expire after a fixed lifetime and are revoked on logout or
 * password change.
 */

import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { audit, newId, type UnitOfWork } from '@wikern/shared';
import { UserNotFoundError, type AppUser } from './roles.ts';
import {
  assertPasswordInput,
  assertUuid,
  InvalidIdentityInputError,
  normalizeEmail,
  PASSWORD_MAX_LENGTH,
  UUID_RE,
} from './validation.ts';

export const USER_SESSION_TOKEN_PREFIX = 'wikern_usr_v1_';
export const USER_SESSION_TTL_SECONDS = 12 * 60 * 60;

const USER_SESSION_SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_USER_SESSION_TOKEN_LENGTH = 256;
const SCRYPT_N = 16_384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_SALT_BYTES = 16;
const SCRYPT_MAX_N = 1 << 17;
const SCRYPT_MAX_R = 32;
const SCRYPT_MAX_P = 16;
const MAX_SESSION_TTL_SECONDS = 365 * 24 * 60 * 60;

export class InvalidUserCredentialsError extends Error {
  readonly code = 'invalid_user_credentials' as const;

  constructor() {
    super('email or password is incorrect');
    this.name = 'InvalidUserCredentialsError';
  }
}

export class InvalidUserSessionError extends Error {
  readonly code = 'invalid_user_session' as const;

  constructor() {
    super('session is invalid, expired, or revoked');
    this.name = 'InvalidUserSessionError';
  }
}

export class UserSessionNotFoundError extends Error {
  readonly code = 'user_session_not_found' as const;
  readonly ref: string;

  constructor(ref: string) {
    super(`user session not found: ${ref}`);
    this.name = 'UserSessionNotFoundError';
    this.ref = ref;
  }
}

export interface UserSession {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
}

export interface IssuedUserSession {
  readonly session: UserSession;
  /** Plaintext token shown once. Never persisted or logged. */
  readonly token: string;
  readonly expiresAt: Date;
}

export interface AuthenticatedUserSession {
  readonly tenantId: string;
  readonly userId: string;
  readonly sessionId: string;
  readonly expiresAt: Date;
}

export interface UserSessionTokenParts {
  readonly tenantId: string;
  readonly secret: string;
}

export interface SessionOptions {
  readonly now?: Date;
  readonly ttlSeconds?: number;
}

export interface PasswordUser extends AppUser {
  readonly email: string;
}

function scryptAsync(
  password: string,
  salt: Buffer,
  keyLength: number,
  options: { N: number; r: number; p: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (error, derivedKey) => {
      if (error !== null) reject(error);
      else resolve(derivedKey);
    });
  });
}

function encodePasswordHash(
  n: number,
  r: number,
  p: number,
  salt: Buffer,
  hash: Buffer,
): string {
  return `scrypt$${n}$${r}$${p}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

interface ParsedPasswordHash {
  readonly n: number;
  readonly r: number;
  readonly p: number;
  readonly salt: Buffer;
  readonly hash: Buffer;
}

function parsePasswordHash(encoded: unknown): ParsedPasswordHash | null {
  if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > 512) return null;
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (
    !Number.isInteger(n) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    n < 1024 ||
    n > SCRYPT_MAX_N ||
    (n & (n - 1)) !== 0 ||
    r < 1 ||
    r > SCRYPT_MAX_R ||
    p < 1 ||
    p > SCRYPT_MAX_P
  ) {
    return null;
  }
  try {
    const salt = Buffer.from(parts[4] ?? '', 'base64url');
    const hash = Buffer.from(parts[5] ?? '', 'base64url');
    if (salt.length < 8 || salt.length > 64 || hash.length < 32 || hash.length > 128) return null;
    return { n, r, p, salt, hash };
  } catch {
    return null;
  }
}

const DUMMY_PASSWORD_HASH = encodePasswordHash(
  SCRYPT_N,
  SCRYPT_R,
  SCRYPT_P,
  Buffer.alloc(SCRYPT_SALT_BYTES),
  Buffer.alloc(SCRYPT_KEY_LENGTH),
);

/** Hash a new/changed password with a fresh random salt and encoded parameters. */
export async function hashUserPassword(password: string): Promise<string> {
  const validated = assertPasswordInput(password);
  const salt = randomBytes(SCRYPT_SALT_BYTES);
  const hash = await scryptAsync(validated, salt, SCRYPT_KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return encodePasswordHash(SCRYPT_N, SCRYPT_R, SCRYPT_P, salt, hash);
}

/** Verify a password against an encoded hash; malformed hashes fail closed. */
export async function verifyUserPassword(password: unknown, encoded: unknown): Promise<boolean> {
  if (typeof password !== 'string' || password.length > PASSWORD_MAX_LENGTH) return false;
  const parsed = parsePasswordHash(encoded);
  if (parsed === null) return false;
  try {
    const derived = await scryptAsync(password, parsed.salt, parsed.hash.length, {
      N: parsed.n,
      r: parsed.r,
      p: parsed.p,
    });
    return derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash);
  } catch {
    return false;
  }
}

export function hashUserSessionSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** Build the opaque session token form. Exported for tests; callers normally use createUserSession. */
export function formatUserSessionToken(tenantId: string, secret: string): string {
  return `${USER_SESSION_TOKEN_PREFIX}${tenantId}_${secret}`;
}

/** Parse and shape-check a session token without touching the database. */
export function parseUserSessionToken(token: string): UserSessionTokenParts | null {
  if (
    typeof token !== 'string' ||
    token.length === 0 ||
    token.length > MAX_USER_SESSION_TOKEN_LENGTH
  ) {
    return null;
  }
  if (!token.startsWith(USER_SESSION_TOKEN_PREFIX)) return null;
  const rest = token.slice(USER_SESSION_TOKEN_PREFIX.length);
  const separator = rest.indexOf('_');
  if (separator === -1) return null;
  const tenantId = rest.slice(0, separator);
  const secret = rest.slice(separator + 1);
  if (!UUID_RE.test(tenantId) || !USER_SESSION_SECRET_RE.test(secret)) return null;
  return { tenantId, secret };
}

interface PasswordLookupRow {
  id: string;
  tenant_id: string;
  name: string;
  email: string | null;
  created_at: Date;
  password_hash: string | null;
}

const SELECT_PASSWORD_USER_SQL = `
  SELECT u.id, u.tenant_id, u.name, u.email, u.created_at, p.password_hash
  FROM app_user u
  LEFT JOIN user_password p
    ON p.tenant_id = u.tenant_id AND p.user_id = u.id
  WHERE u.tenant_id = $1 AND lower(u.email) = $2;
`;

/**
 * Verify an email/password pair inside the caller's tenant.
 *
 * Unknown email/tenant and password-less users still execute one scrypt
 * verification against a dummy hash so failures have a uniform shape and cost.
 */
export async function authenticateUserPassword(
  uow: UnitOfWork,
  input: { readonly email: string; readonly password: string },
): Promise<PasswordUser> {
  const email = normalizeEmail(input.email);
  const password = assertPasswordInput(input.password, { enforceMinimum: false });

  const result = (await uow.client.query(SELECT_PASSWORD_USER_SQL, [uow.tenantId, email])) as {
    rows: PasswordLookupRow[];
  };
  const row = result.rows[0];
  if (row === undefined || row.email === null || row.password_hash === null) {
    await verifyUserPassword(password, DUMMY_PASSWORD_HASH);
    throw new InvalidUserCredentialsError();
  }

  const valid = await verifyUserPassword(password, row.password_hash);
  if (!valid) throw new InvalidUserCredentialsError();

  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    email: row.email,
    createdAt: row.created_at,
  };
}

const UPSERT_PASSWORD_SQL = `
  INSERT INTO user_password (tenant_id, user_id, password_hash, updated_at)
  VALUES ($1, $2, $3, now())
  ON CONFLICT (tenant_id, user_id)
  DO UPDATE SET password_hash = EXCLUDED.password_hash, updated_at = now()
  RETURNING updated_at;
`;

const REVOKED_ACTIVE_SESSIONS_SQL = `
  UPDATE user_session
  SET revoked_at = $3
  WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL
  RETURNING id;
`;

async function revokeActiveSessions(
  uow: UnitOfWork,
  userId: string,
  revokedAt: Date,
): Promise<number> {
  const result = (await uow.client.query(REVOKED_ACTIVE_SESSIONS_SQL, [
    uow.tenantId,
    userId,
    revokedAt,
  ])) as { rows: Array<{ id: string }> };
  return result.rows.length;
}

export interface SetUserPasswordResult {
  readonly userId: string;
  readonly updatedAt: Date;
  readonly revokedSessions: number;
}

/**
 * Set or rotate a user's password. All active sessions for the user are revoked
 * in the same transaction. Does not bump `authorization_epoch` (no grants change).
 */
export async function setUserPassword(
  uow: UnitOfWork,
  userId: string,
  password: string,
  options: { readonly now?: Date } = {},
): Promise<SetUserPasswordResult> {
  assertUuid(userId, 'userId');
  const validated = assertPasswordInput(password);
  const found = (await uow.client.query('SELECT id FROM app_user WHERE id = $1;', [userId])) as {
    rows: Array<{ id: string }>;
  };
  if (found.rows[0] === undefined) throw new UserNotFoundError(userId);

  const passwordHash = await hashUserPassword(validated);
  const updated = (await uow.client.query(UPSERT_PASSWORD_SQL, [
    uow.tenantId,
    userId,
    passwordHash,
  ])) as { rows: Array<{ updated_at: Date }> };
  const updatedAt = updated.rows[0]?.updated_at;
  if (updatedAt === undefined) throw new Error('password upsert returned no row');

  const now = options.now ?? new Date();
  const revokedSessions = await revokeActiveSessions(uow, userId, now);

  await audit(uow, {
    actorType: 'system',
    actorId: 'system',
    action: 'user.password_updated',
    resourceType: 'app_user',
    resourceId: userId,
    changedFields: ['password_hash'],
  });
  if (revokedSessions > 0) {
    await audit(uow, {
      actorType: 'system',
      actorId: 'system',
      action: 'user.sessions_revoked',
      resourceType: 'user_session',
      resourceId: userId,
      changedFields: ['revoked_at'],
    });
  }

  return { userId, updatedAt, revokedSessions };
}

const INSERT_SESSION_SQL = `
  INSERT INTO user_session (id, tenant_id, user_id, token_hash, created_at, expires_at)
  VALUES ($1, $2, $3, $4, $5, $6)
  RETURNING id, tenant_id, user_id, created_at, expires_at, revoked_at;
`;

interface SessionRow {
  id: string;
  tenant_id: string;
  user_id: string;
  created_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
}

function toSession(row: SessionRow): UserSession {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    userId: row.user_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
  };
}

const SELECT_USER_SESSIONS_SQL = `
  SELECT id, tenant_id, user_id, created_at, expires_at, revoked_at
  FROM user_session
  WHERE tenant_id = $1 AND user_id = $2
  ORDER BY created_at, id;
`;

/**
 * List a user's sessions in the caller's tenant with metadata only (never token
 * hashes). Throws {@link UserNotFoundError} when the user is absent from the tenant.
 */
export async function listUserSessions(
  uow: UnitOfWork,
  userId: string,
): Promise<UserSession[]> {
  assertUuid(userId, 'userId');
  const found = (await uow.client.query('SELECT id FROM app_user WHERE id = $1;', [userId])) as {
    rows: Array<{ id: string }>;
  };
  if (found.rows[0] === undefined) throw new UserNotFoundError(userId);

  const result = (await uow.client.query(SELECT_USER_SESSIONS_SQL, [
    uow.tenantId,
    userId,
  ])) as { rows: SessionRow[] };
  return result.rows.map(toSession);
}

function assertTtlSeconds(value: number): number {
  if (!Number.isFinite(value) || value <= 0 || value > MAX_SESSION_TTL_SECONDS) {
    throw new InvalidIdentityInputError(
      `session ttlSeconds must be a positive number up to ${MAX_SESSION_TTL_SECONDS}`,
    );
  }
  return value;
}

export async function createUserSession(
  uow: UnitOfWork,
  userId: string,
  options: SessionOptions = {},
): Promise<IssuedUserSession> {
  assertUuid(userId, 'userId');
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new InvalidIdentityInputError('now must be a valid Date');
  const ttlSeconds = assertTtlSeconds(options.ttlSeconds ?? USER_SESSION_TTL_SECONDS);
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

  const user = (await uow.client.query('SELECT id FROM app_user WHERE id = $1;', [userId])) as {
    rows: Array<{ id: string }>;
  };
  if (user.rows[0] === undefined) throw new UserNotFoundError(userId);

  const secret = randomBytes(32).toString('base64url');
  const token = formatUserSessionToken(uow.tenantId, secret);
  const tokenHash = hashUserSessionSecret(secret);
  const id = newId();
  const result = (await uow.client.query(INSERT_SESSION_SQL, [
    id,
    uow.tenantId,
    userId,
    tokenHash,
    now,
    expiresAt,
  ])) as { rows: SessionRow[] };
  const row = result.rows[0];
  if (row === undefined) throw new Error('session insert returned no row');

  await audit(uow, {
    actorType: 'user',
    actorId: userId,
    action: 'user.login_succeeded',
    resourceType: 'user_session',
    resourceId: id,
    changedFields: ['user_id', 'expires_at'],
  });

  return { session: toSession(row), token, expiresAt };
}

const AUTHENTICATE_SESSION_SQL = `
  SELECT s.id, s.tenant_id, s.user_id, s.expires_at, s.revoked_at
  FROM user_session s
  JOIN app_user u ON u.tenant_id = s.tenant_id AND u.id = s.user_id
  WHERE s.tenant_id = $1 AND s.token_hash = $2;
`;

export async function authenticateUserSession(
  uow: UnitOfWork,
  token: string,
  options: { readonly now?: Date } = {},
): Promise<AuthenticatedUserSession> {
  const parts = parseUserSessionToken(token);
  if (parts === null || parts.tenantId !== uow.tenantId) throw new InvalidUserSessionError();

  const result = (await uow.client.query(AUTHENTICATE_SESSION_SQL, [
    uow.tenantId,
    hashUserSessionSecret(parts.secret),
  ])) as {
    rows: Array<{
      id: string;
      tenant_id: string;
      user_id: string;
      expires_at: Date;
      revoked_at: Date | null;
    }>;
  };
  const row = result.rows[0];
  if (row === undefined || row.revoked_at !== null) throw new InvalidUserSessionError();

  const now = options.now ?? new Date();
  if (row.expires_at.getTime() <= now.getTime()) throw new InvalidUserSessionError();

  return {
    tenantId: row.tenant_id,
    userId: row.user_id,
    sessionId: row.id,
    expiresAt: row.expires_at,
  };
}

const SELECT_SESSION_FOR_UPDATE_SQL = `
  SELECT id, tenant_id, user_id, created_at, expires_at, revoked_at
  FROM user_session
  WHERE id = $1 AND tenant_id = $2
  FOR UPDATE;
`;

const REVOKE_SESSION_SQL = `
  UPDATE user_session
  SET revoked_at = $2
  WHERE id = $1 AND tenant_id = $3
  RETURNING id, tenant_id, user_id, created_at, expires_at, revoked_at;
`;

/**
 * Revoke one session. Re-revoking an already-revoked session returns the existing
 * row without another audit entry (idempotent at the identity seam).
 */
export async function revokeUserSession(
  uow: UnitOfWork,
  sessionId: string,
  options: { readonly now?: Date } = {},
): Promise<UserSession> {
  assertUuid(sessionId, 'sessionId');
  const found = (await uow.client.query(SELECT_SESSION_FOR_UPDATE_SQL, [
    sessionId,
    uow.tenantId,
  ])) as {
    rows: SessionRow[];
  };
  const existing = found.rows[0];
  if (existing === undefined) throw new UserSessionNotFoundError(sessionId);
  if (existing.revoked_at !== null) return toSession(existing);

  const now = options.now ?? new Date();
  const updated = (await uow.client.query(REVOKE_SESSION_SQL, [
    sessionId,
    now,
    uow.tenantId,
  ])) as {
    rows: SessionRow[];
  };
  const row = updated.rows[0];
  if (row === undefined) throw new UserSessionNotFoundError(sessionId);

  await audit(uow, {
    actorType: 'user',
    actorId: row.user_id,
    action: 'user.logout',
    resourceType: 'user_session',
    resourceId: row.id,
    changedFields: ['revoked_at'],
  });

  return toSession(row);
}

/** Revoke all active sessions for a user; returns how many were revoked. */
export async function revokeUserSessions(
  uow: UnitOfWork,
  userId: string,
  options: { readonly now?: Date } = {},
): Promise<number> {
  assertUuid(userId, 'userId');
  const now = options.now ?? new Date();
  const revoked = await revokeActiveSessions(uow, userId, now);
  if (revoked > 0) {
    await audit(uow, {
      actorType: 'system',
      actorId: 'system',
      action: 'user.sessions_revoked',
      resourceType: 'user_session',
      resourceId: userId,
      changedFields: ['revoked_at'],
    });
  }
  return revoked;
}
