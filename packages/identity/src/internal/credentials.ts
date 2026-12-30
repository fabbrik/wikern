/**
 * Agent identities and tenant-bound bearer credentials (ADR 0002).
 *
 * Tokens use the opaque form `wikern_v1_<tenant-uuid>_<43-char base64url secret>`.
 * The visible tenant id lets the request path establish RLS tenant context
 * before looking up the hashed secret; it is not treated as a secret itself.
 * Only a SHA-256 digest of the secret is stored.
 */

import { createHash, randomBytes } from 'node:crypto';
import { audit, newId, type UnitOfWork } from '@wikern/shared';
import { bumpAuthorizationEpoch } from './authorization.ts';
import { normalizeScopes } from './scopes.ts';
import { UUID_RE, assertNonEmptyText, InvalidIdentityInputError } from './validation.ts';

export { allowsAction } from './scopes.ts';
export { InvalidIdentityInputError } from './validation.ts';

export const CREDENTIAL_TOKEN_PREFIX = 'wikern_v1_';
const CREDENTIAL_TOKEN_VERSION = 'v1';
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;
const MAX_LABEL_LENGTH = 200;
const MAX_AGENT_NAME_LENGTH = 200;

export class InvalidCredentialError extends Error {
  readonly code = 'invalid_credential' as const;

  constructor() {
    super('credential is invalid, expired, or revoked');
    this.name = 'InvalidCredentialError';
  }
}

export class AgentNotFoundError extends Error {
  readonly code = 'agent_not_found' as const;
  readonly ref: string;

  constructor(ref: string) {
    super(`agent not found: ${ref}`);
    this.name = 'AgentNotFoundError';
    this.ref = ref;
  }
}

export class CredentialNotFoundError extends Error {
  readonly code = 'credential_not_found' as const;
  readonly ref: string;

  constructor(ref: string) {
    super(`credential not found: ${ref}`);
    this.name = 'CredentialNotFoundError';
    this.ref = ref;
  }
}

export class CredentialNotActiveError extends Error {
  readonly code = 'credential_not_active' as const;
  readonly ref: string;

  constructor(ref: string) {
    super(`credential is revoked and cannot be rotated: ${ref}`);
    this.name = 'CredentialNotActiveError';
    this.ref = ref;
  }
}

export interface Agent {
  readonly id: string;
  readonly tenantId: string;
  readonly name: string;
  readonly createdAt: Date;
}

export interface AgentCredential {
  readonly id: string;
  readonly tenantId: string;
  readonly agentId: string;
  readonly label: string;
  readonly scopes: readonly string[];
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
  readonly createdAt: Date;
}

export interface IssuedCredential {
  readonly credential: AgentCredential;
  /** Plaintext token shown once. Never persisted or logged. */
  readonly token: string;
}

export interface AuthenticatedAgent {
  readonly tenantId: string;
  readonly agentId: string;
  readonly credentialId: string;
  readonly scopes: readonly string[];
}

export interface CredentialTokenParts {
  readonly tenantId: string;
  readonly secret: string;
}

export interface IssueCredentialInput {
  readonly agentId: string;
  readonly label: string;
  readonly scopes: readonly string[];
  readonly expiresAt?: Date;
}

export interface RotateCredentialInput {
  readonly label: string;
  readonly scopes: readonly string[];
  readonly expiresAt?: Date;
}

export interface RotatedCredential {
  /** The previously active credential, now revoked. */
  readonly revoked: AgentCredential;
  /** The replacement credential; its plaintext token is shown once. */
  readonly issued: IssuedCredential;
}

export interface AuthenticateOptions {
  readonly now?: Date;
}

/** Hash the secret half of a credential token. Public only so tests can verify storage. */
export function hashCredentialSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

/** Build the opaque token form. Exported for tests; callers normally use issueCredential. */
export function formatCredentialToken(tenantId: string, secret: string): string {
  return `${CREDENTIAL_TOKEN_PREFIX}${tenantId}_${secret}`;
}

/**
 * Parse and shape-check an opaque credential token without touching the database.
 * Returns null for anything malformed or for non-canonical tenant ids.
 */
export function parseCredentialToken(token: string): CredentialTokenParts | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > 200) return null;
  if (!token.startsWith(CREDENTIAL_TOKEN_PREFIX)) return null;
  const rest = token.slice(CREDENTIAL_TOKEN_PREFIX.length);
  const separator = rest.indexOf('_');
  if (separator === -1) return null;
  const tenantId = rest.slice(0, separator);
  const secret = rest.slice(separator + 1);
  if (!UUID_RE.test(tenantId) || !SECRET_RE.test(secret)) return null;
  return { tenantId, secret };
}

interface AgentRow {
  id: string;
  tenant_id: string;
  name: string;
  created_at: Date;
}

interface CredentialRow {
  id: string;
  tenant_id: string;
  agent_id: string;
  label: string;
  scopes: string[];
  expires_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
}

function toAgent(row: AgentRow): Agent {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    name: row.name,
    createdAt: row.created_at,
  };
}

function toCredential(row: CredentialRow): AgentCredential {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    agentId: row.agent_id,
    label: row.label,
    scopes: row.scopes,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  };
}

const INSERT_AGENT_SQL = `
  INSERT INTO agent (id, tenant_id, name)
  VALUES ($1, $2, $3)
  RETURNING id, tenant_id, name, created_at;
`;

const SELECT_AGENT_SQL = `
  SELECT id, tenant_id, name, created_at
  FROM agent
  WHERE id = $1;
`;

const SELECT_AGENTS_SQL = `
  SELECT id, tenant_id, name, created_at
  FROM agent
  ORDER BY created_at, id;
`;

export async function createAgent(
  uow: UnitOfWork,
  input: { readonly name: string },
): Promise<Agent> {
  const name = assertNonEmptyText(input.name, 'name', MAX_AGENT_NAME_LENGTH);
  const id = newId();
  const result = (await uow.client.query(INSERT_AGENT_SQL, [id, uow.tenantId, name])) as {
    rows: AgentRow[];
  };
  const row = result.rows[0];
  if (row === undefined) throw new Error('agent insert returned no row');

  await audit(uow, {
    actorType: 'system',
    actorId: 'system',
    action: 'agent.created',
    resourceType: 'agent',
    resourceId: id,
    changedFields: ['name'],
  });

  return toAgent(row);
}

/** List agents in the caller's tenant without secrets, ordered deterministically. */
export async function listAgents(uow: UnitOfWork): Promise<Agent[]> {
  const result = (await uow.client.query(SELECT_AGENTS_SQL)) as { rows: AgentRow[] };
  return result.rows.map(toAgent);
}

const INSERT_CREDENTIAL_SQL = `
  INSERT INTO agent_credential (id, tenant_id, agent_id, label, token_hash, scopes, expires_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
  RETURNING id, tenant_id, agent_id, label, scopes, expires_at, revoked_at, created_at;
`;

/**
 * Issue a credential for an existing agent in the caller's tenant.
 * Returns the plaintext token once; only its digest is stored.
 */
export async function issueCredential(
  uow: UnitOfWork,
  input: IssueCredentialInput,
): Promise<IssuedCredential> {
  const label = assertNonEmptyText(input.label, 'label', MAX_LABEL_LENGTH);
  const scopes = normalizeScopes(input.scopes);
  if (typeof input.agentId !== 'string' || !UUID_RE.test(input.agentId)) {
    throw new InvalidIdentityInputError('agentId must be a well-formed UUID');
  }
  if (input.expiresAt !== undefined) {
    if (!(input.expiresAt instanceof Date) || Number.isNaN(input.expiresAt.getTime())) {
      throw new InvalidIdentityInputError('expiresAt must be a valid Date');
    }
  }

  const agentResult = (await uow.client.query(SELECT_AGENT_SQL, [input.agentId])) as {
    rows: AgentRow[];
  };
  if (agentResult.rows[0] === undefined) throw new AgentNotFoundError(input.agentId);

  const secret = randomBytes(32).toString('base64url');
  const token = formatCredentialToken(uow.tenantId, secret);
  const tokenHash = hashCredentialSecret(secret);
  const id = newId();

  const result = (await uow.client.query(INSERT_CREDENTIAL_SQL, [
    id,
    uow.tenantId,
    input.agentId,
    label,
    tokenHash,
    scopes,
    input.expiresAt ?? null,
  ])) as { rows: CredentialRow[] };
  const row = result.rows[0];
  if (row === undefined) throw new Error('credential insert returned no row');

  await bumpAuthorizationEpoch(uow);

  await audit(uow, {
    actorType: 'system',
    actorId: 'system',
    action: 'credential.issued',
    resourceType: 'agent_credential',
    resourceId: id,
    afterHash: tokenHash,
    changedFields: ['agent_id', 'label', 'token_hash', 'scopes', 'expires_at'],
  });

  return { credential: toCredential(row), token };
}

const AUTHENTICATE_SQL = `
  SELECT id, tenant_id, agent_id, scopes, expires_at, revoked_at
  FROM agent_credential
  WHERE tenant_id = $1 AND token_hash = $2;
`;

const SELECT_CREDENTIALS_SQL = `
  SELECT id, tenant_id, agent_id, label, scopes, expires_at, revoked_at, created_at
  FROM agent_credential
  ORDER BY created_at, id;
`;

/**
 * List credentials in the caller's tenant with metadata only (never token hashes).
 */
export async function listCredentials(uow: UnitOfWork): Promise<AgentCredential[]> {
  const result = (await uow.client.query(SELECT_CREDENTIALS_SQL)) as {
    rows: CredentialRow[];
  };
  return result.rows.map(toCredential);
}

const REVOKE_SELECT_SQL = `
  SELECT id, tenant_id, agent_id, label, token_hash, scopes, expires_at, revoked_at, created_at
  FROM agent_credential
  WHERE id = $1
  FOR UPDATE;
`;

const REVOKE_UPDATE_SQL = `
  UPDATE agent_credential
  SET revoked_at = $2
  WHERE id = $1
  RETURNING id, tenant_id, agent_id, label, scopes, expires_at, revoked_at, created_at;
`;

/**
 * Authenticate a token inside the tenant-scoped unit of work.
 * Throws {@link InvalidCredentialError} for malformed, unknown, expired, or
 * revoked credentials so callers can return one uniform 401.
 */
export async function authenticateCredential(
  uow: UnitOfWork,
  token: string,
  options: AuthenticateOptions = {},
): Promise<AuthenticatedAgent> {
  const parts = parseCredentialToken(token);
  if (parts === null || parts.tenantId !== uow.tenantId) throw new InvalidCredentialError();

  const result = (await uow.client.query(AUTHENTICATE_SQL, [
    uow.tenantId,
    hashCredentialSecret(parts.secret),
  ])) as {
    rows: Array<{
      id: string;
      tenant_id: string;
      agent_id: string;
      scopes: string[];
      expires_at: Date | null;
      revoked_at: Date | null;
    }>;
  };
  const row = result.rows[0];
  if (row === undefined) throw new InvalidCredentialError();
  if (row.revoked_at !== null) throw new InvalidCredentialError();

  const now = options.now ?? new Date();
  if (row.expires_at !== null && row.expires_at.getTime() <= now.getTime()) {
    throw new InvalidCredentialError();
  }

  return {
    tenantId: row.tenant_id,
    agentId: row.agent_id,
    credentialId: row.id,
    scopes: row.scopes,
  };
}

interface RevokeRow extends CredentialRow {
  token_hash: string;
}

/**
 * Revoke a credential in the caller's tenant. Revocation is idempotent:
 * already-revoked credentials are returned unchanged without another audit entry.
 */
export async function revokeCredential(
  uow: UnitOfWork,
  credentialId: string,
  options: AuthenticateOptions = {},
): Promise<AgentCredential> {
  if (typeof credentialId !== 'string' || !UUID_RE.test(credentialId)) {
    throw new InvalidIdentityInputError('credentialId must be a well-formed UUID');
  }

  const found = (await uow.client.query(REVOKE_SELECT_SQL, [credentialId])) as {
    rows: RevokeRow[];
  };
  const existing = found.rows[0];
  if (existing === undefined) throw new CredentialNotFoundError(credentialId);
  if (existing.revoked_at !== null) return toCredential(existing);

  const revokedAt = options.now ?? new Date();
  const updated = (await uow.client.query(REVOKE_UPDATE_SQL, [credentialId, revokedAt])) as {
    rows: CredentialRow[];
  };
  const row = updated.rows[0];
  if (row === undefined) throw new CredentialNotFoundError(credentialId);

  await bumpAuthorizationEpoch(uow);

  await audit(uow, {
    actorType: 'system',
    actorId: 'system',
    action: 'credential.revoked',
    resourceType: 'agent_credential',
    resourceId: credentialId,
    beforeHash: existing.token_hash,
    changedFields: ['revoked_at'],
  });

  return toCredential(row);
}

const SELECT_CREDENTIAL_FOR_UPDATE_SQL = `
  SELECT id, agent_id, revoked_at
  FROM agent_credential
  WHERE id = $1 AND tenant_id = $2
  FOR UPDATE;
`;

/**
 * Atomically replace an active credential with a new one for the same agent.
 * The target row is locked before issuing the replacement so concurrent
 * rotations cannot both succeed; the old credential is revoked and the new
 * credential is issued in the caller's transaction (including their audit
 * entries and epoch bumps). Rotating an unknown, cross-tenant, or already
 * revoked credential fails without issuing anything.
 */
export async function rotateCredential(
  uow: UnitOfWork,
  credentialId: string,
  input: RotateCredentialInput,
): Promise<RotatedCredential> {
  if (typeof credentialId !== 'string' || !UUID_RE.test(credentialId)) {
    throw new InvalidIdentityInputError('credentialId must be a well-formed UUID');
  }

  const found = (await uow.client.query(SELECT_CREDENTIAL_FOR_UPDATE_SQL, [
    credentialId,
    uow.tenantId,
  ])) as { rows: Array<{ id: string; agent_id: string; revoked_at: Date | null }> };
  const existing = found.rows[0];
  if (existing === undefined) throw new CredentialNotFoundError(credentialId);
  if (existing.revoked_at !== null) throw new CredentialNotActiveError(credentialId);

  const issued = await issueCredential(uow, {
    agentId: existing.agent_id,
    label: input.label,
    scopes: input.scopes,
    ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
  });
  const revoked = await revokeCredential(uow, credentialId);

  return { revoked, issued };
}

export { CREDENTIAL_TOKEN_VERSION };
