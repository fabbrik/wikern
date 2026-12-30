/**
 * @wikern/shared — cross-cutting primitives every module may import.
 *
 * This package owns no domain entities and depends on no domain package.
 * It is the only package any other package may import freely (AD-10).
 */
export { loadConfig, ConfigError, type Config } from './config.ts';
export { wikernError, type ErrorShape } from './errors.ts';
export { newId } from './ids.ts';
export {
  parseEnvelope,
  assertThinPayload,
  EnvelopeError,
  UnknownEnvelopeVersionError,
  ENVELOPE_VERSION,
  MAX_PAYLOAD_STRING_LENGTH,
  type DomainEvent,
  type EventPayload,
  type PayloadValue,
} from './events.ts';
export { emit, OutboxError, type EmitInput, type OutboxKind } from './outbox.ts';
export { txAdapter, type PgBossDatabase } from './jobs.ts';
export { audit, SYSTEM_ACTOR_ID, type AuditEntry, type ActorType } from './audit-entry.ts';
export { assertDigest, assertFieldNames, ContentByValueError } from './content-by-reference.ts';
export * from './metrics.ts';
export * from './ssrf.ts';
export * from './secrets.ts';
export * from './trace.ts';
export { CORRELATION_HEADER, resolveCorrelationId, isValidCorrelationId } from './correlation.ts';
export { RETENTION_FLOOR_DAYS, RetentionFloorError, assertAtOrAboveFloor } from './retention.ts';
export { withTenant, withTransaction, TenantContextError, TENANT_GUC, type Queryable, type UnitOfWork, type TransactionScope, type PoolLike, type PoolClientLike } from './tenant.ts';
export { assertCannotBypassRls, RlsAssertionError } from './rls-assertion.ts';
export { withScope, type TenantScope } from './repository.ts';
