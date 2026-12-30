/**
 * @wikern/audit — public interface.
 *
 * Sole writer (AD-9) of: AuditEvent, ChainAnchor, outbox.
 *
 * AD-10 makes this the only true leaf: it imports no other domain package. The
 * dispatcher and chainer stay leaf-safe by taking their collaborators as
 * arguments — consumers for the dispatcher, an id factory for the chainer —
 * rather than importing them.
 */
export {
  dispatchOnce,
  type Consumer,
  type DispatcherOptions,
  type DispatchResult,
  type Queryable,
} from './internal/dispatcher.ts';
export { oncePerEvent } from './internal/consumption.ts';
export { chainOnce, type ChainerOptions, type ChainResult } from './internal/chainer.ts';
export { verifyChain, type VerifyResult, type ChainBreak, type ChainBreakKind } from './internal/verify.ts';
export {
  canonicalize,
  computeRecordHash,
  hashContent,
  sha256Hex,
  CanonicalizationError,
  GENESIS_HASH,
  CHAIN_VERSION,
  type CanonicalValue,
  type HashableRecord,
} from './internal/canonical.ts';
export { expireIdempotencyKeys, IDEMPOTENCY_RETENTION_HOURS } from './internal/idempotency-cleanup.ts';
export {
  deletable,
  extendRetention,
  recordRetention,
  applyTenantRetention,
  setTenantRetention,
  effectiveRetentionDays,
  retainedUntil,
  retentionOrphans,
  type RetainedRecordType,
} from './internal/retention.ts';
export const MODULE_NAME = 'audit' as const;
