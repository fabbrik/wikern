/**
 * The transactional outbox (AD-25).
 *
 * The state change, its domain event, and its audit entry commit in ONE
 * transaction. A separate dispatcher publishes afterwards, at-least-once, with
 * consumers idempotent per `eventId`.
 *
 * What this buys: a crash between "the write committed" and "the event was
 * published" is impossible, because there is no gap — the event is part of the
 * write. The classic alternative, publishing after commit, has a window in which
 * a page exists with no chunks and nothing in the system knows it.
 *
 * `emit()` requires a {@link UnitOfWork}, which only `withTenant` constructs.
 * Calling it outside a transaction is therefore a TYPE error, not a runtime one —
 * no need to interrogate the database about whether a transaction is in progress,
 * and no way to forget.
 */

import { type UnitOfWork } from './tenant.ts';
import { assertThinPayload, parseEnvelope, ENVELOPE_VERSION, type DomainEvent, type EventPayload } from './events.ts';
import { newId } from './ids.ts';

/**
 * `event` rows are published to consumers. `audit` rows are the append-only
 * ledger (Story 1.4), which rides the same transaction precisely so that an
 * unaudited write is structurally impossible.
 */
export type OutboxKind = 'event' | 'audit';

export class OutboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutboxError';
  }
}

export interface EmitInput {
  readonly type: string;
  readonly aggregateId: string;
  readonly aggregateVersion: number;
  readonly payload: EventPayload;
  /** Defaults to `event`. */
  readonly kind?: OutboxKind;
  /** Supplied only by tests that need a deterministic id. */
  readonly eventId?: string;
  readonly occurredAt?: string;
}

const INSERT_SQL = `
  INSERT INTO outbox (
    id, event_id, kind, type, version, tenant_id,
    aggregate_id, aggregate_version, occurred_at, payload
  )
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
  ON CONFLICT (event_id) DO NOTHING
  RETURNING event_id;
`;

/**
 * Append an event to the outbox on the caller's connection, inside the caller's
 * transaction.
 *
 * Idempotent per `eventId`: a producer retried after an ambiguous failure inserts
 * nothing the second time rather than duplicating the event.
 *
 * @throws {OutboxError} if the envelope is malformed or the payload is not thin.
 */
export async function emit(uow: UnitOfWork, input: EmitInput): Promise<DomainEvent> {
  const envelope: DomainEvent = {
    eventId: input.eventId ?? newId(),
    type: input.type,
    version: ENVELOPE_VERSION,
    tenantId: uow.tenantId,
    aggregateId: input.aggregateId,
    aggregateVersion: input.aggregateVersion,
    occurredAt: input.occurredAt ?? new Date().toISOString(),
    payload: input.payload,
  };

  // Validate before touching SQL so a bad envelope fails as a named error rather
  // than as a constraint violation three layers down.
  assertThinPayload(envelope.payload);
  const validated = parseEnvelope(envelope);

  const kind: OutboxKind = input.kind ?? 'event';

  await uow.client.query(INSERT_SQL, [
    newId(),
    validated.eventId,
    kind,
    validated.type,
    validated.version,
    validated.tenantId,
    validated.aggregateId,
    validated.aggregateVersion,
    validated.occurredAt,
    JSON.stringify(validated.payload),
  ]);

  return validated;
}
