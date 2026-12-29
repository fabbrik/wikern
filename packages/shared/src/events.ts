/**
 * Domain event envelope — fixed and versioned (AD-21).
 *
 * The envelope shape is a contract between every producer and every consumer.
 * Two rules carry it, and both are enforced here rather than documented:
 *
 *  1. **The payload is THIN** — identifiers and version only, never content.
 *     Consumers fetch content through the owning module's interface. A fat
 *     payload is a silent architectural violation that consumers start
 *     depending on, so `assertThinPayload` rejects it at emit time.
 *
 *  2. **Unknown major versions are REJECTED**, never parsed best-effort. A
 *     consumer that guesses at a shape it does not understand corrupts a
 *     projection quietly; one that refuses fails loudly and gets fixed.
 */

/** Envelope version this build produces and understands. */
export const ENVELOPE_VERSION = 1;

/**
 * Maximum length of any string value in a payload.
 *
 * A UUID (36) and a slug fit comfortably; a page body does not. The exact number
 * is arbitrary — what matters is that it is chosen once, stated in the error, and
 * small enough that content cannot masquerade as an identifier.
 */
export const MAX_PAYLOAD_STRING_LENGTH = 128;

/** Payload values are identifiers and scalars. Nothing else. */
export type PayloadValue = string | number | boolean | null;
export type EventPayload = Readonly<Record<string, PayloadValue>>;

export interface DomainEvent<TPayload extends EventPayload = EventPayload> {
  readonly eventId: string;
  /** `<Entity><PastTenseVerb>`, e.g. "PageVersionPublished". */
  readonly type: string;
  /** Major version. Consumers reject unknown majors. */
  readonly version: number;
  readonly tenantId: string;
  readonly aggregateId: string;
  readonly aggregateVersion: number;
  /** UTC ISO-8601. */
  readonly occurredAt: string;
  readonly payload: TPayload;
}

export class EnvelopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvelopeError';
  }
}

/** Raised specifically for an unrecognised major version, so callers can route it. */
export class UnknownEnvelopeVersionError extends EnvelopeError {
  readonly received: number;
  readonly supported: number;

  constructor(received: number) {
    super(
      `unsupported envelope version ${received} (this build understands ${ENVELOPE_VERSION}). ` +
        `Rejecting rather than parsing best-effort — a consumer that guesses at an unknown shape ` +
        `corrupts a projection quietly.`,
    );
    this.name = 'UnknownEnvelopeVersionError';
    this.received = received;
    this.supported = ENVELOPE_VERSION;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * `<Entity><PastTenseVerb>` — PascalCase, at least two words.
 *
 * Each word needs a body (`[a-z0-9]+`), not just a capital. With `*` instead of
 * `+`, "PAGE" reads as four one-letter words and passes.
 */
const TYPE_RE = /^(?:[A-Z][a-z0-9]+){2,}$/;

/**
 * Reject anything that is not an identifier or scalar (AD-21).
 *
 * @throws {EnvelopeError} naming the offending key and the bound, so the fix is obvious.
 */
export function assertThinPayload(payload: unknown): asserts payload is EventPayload {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new EnvelopeError('payload must be a plain object of identifiers and scalars');
  }

  for (const [key, value] of Object.entries(payload)) {
    if (value === null) continue;
    const kind = typeof value;

    if (kind !== 'string' && kind !== 'number' && kind !== 'boolean') {
      throw new EnvelopeError(
        `payload.${key} is ${Array.isArray(value) ? 'an array' : `a ${kind}`} — payloads carry ` +
          `identifiers and scalars only, never content or nested structures (AD-21). Consumers fetch ` +
          `content through the owning module's interface.`,
      );
    }

    if (kind === 'string' && (value as string).length > MAX_PAYLOAD_STRING_LENGTH) {
      throw new EnvelopeError(
        `payload.${key} is ${(value as string).length} characters, over the ${MAX_PAYLOAD_STRING_LENGTH} ` +
          `limit — payloads carry identifiers, not content (AD-21). Emit the identifier and let the ` +
          `consumer fetch what it needs.`,
      );
    }
  }
}

/**
 * Validate an envelope, whether freshly constructed or read back from the outbox.
 *
 * @throws {UnknownEnvelopeVersionError} for a major version this build does not know.
 * @throws {EnvelopeError} for any other structural problem.
 */
export function parseEnvelope(raw: unknown): DomainEvent {
  if (raw === null || typeof raw !== 'object') {
    throw new EnvelopeError('envelope must be an object');
  }
  const e = raw as Record<string, unknown>;

  // Version first: an unknown major means every other field is unreliable.
  const version = e['version'];
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw new EnvelopeError('envelope.version must be an integer');
  }
  if (version !== ENVELOPE_VERSION) {
    throw new UnknownEnvelopeVersionError(version);
  }

  for (const field of ['eventId', 'tenantId', 'aggregateId'] as const) {
    const value = e[field];
    if (typeof value !== 'string' || !UUID_RE.test(value)) {
      throw new EnvelopeError(`envelope.${field} must be a UUID (received ${JSON.stringify(value)})`);
    }
  }

  const type = e['type'];
  if (typeof type !== 'string' || !TYPE_RE.test(type)) {
    throw new EnvelopeError(
      `envelope.type must be PascalCase <Entity><PastTenseVerb>, e.g. "PageVersionPublished" ` +
        `(received ${JSON.stringify(type)})`,
    );
  }

  const aggregateVersion = e['aggregateVersion'];
  if (typeof aggregateVersion !== 'number' || !Number.isInteger(aggregateVersion) || aggregateVersion < 1) {
    throw new EnvelopeError('envelope.aggregateVersion must be a positive integer');
  }

  const occurredAt = e['occurredAt'];
  if (typeof occurredAt !== 'string' || Number.isNaN(Date.parse(occurredAt))) {
    throw new EnvelopeError('envelope.occurredAt must be an ISO-8601 timestamp');
  }

  assertThinPayload(e['payload']);

  return {
    eventId: e['eventId'] as string,
    type,
    version,
    tenantId: e['tenantId'] as string,
    aggregateId: e['aggregateId'] as string,
    aggregateVersion,
    occurredAt,
    payload: e['payload'],
  };
}
