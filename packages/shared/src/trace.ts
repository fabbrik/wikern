/**
 * W3C Trace Context (NFR-33, NFR-32).
 *
 * ── Scope, stated plainly ───────────────────────────────────────────────────
 *
 * This implements trace context PROPAGATION and correlation — parsing an
 * inbound `traceparent`, continuing the trace, emitting ids on every log line,
 * and passing a valid header to outbound calls. It is NOT a full OpenTelemetry
 * SDK: there is no exporter, no collector, no sampling policy, and no automatic
 * instrumentation of the database driver.
 *
 * That boundary is deliberate rather than an omission to discover later. The
 * hard part of distributed tracing is agreeing on identifiers ACROSS services,
 * and getting that wrong is expensive to correct once services exist — trace ids
 * minted inconsistently cannot be joined retroactively. The easy part is
 * shipping spans to a backend, which is a dependency and a config block that can
 * be added whenever a backend is chosen. So the identifier contract is fixed
 * now, at the point where it is cheap, and the export path is left open.
 *
 * When an OTel exporter is adopted, `parseTraceparent` and `formatTraceparent`
 * are what it must agree with. Their format is the W3C spec, so it will.
 *
 * ── Why not just reuse the correlation id ───────────────────────────────────
 *
 * `correlationId` (NFR-32) identifies one REQUEST as it moves through the
 * system and appears in audit records. A trace id identifies a whole causal
 * operation, which may span several requests — an ingestion that fans out into
 * chunking, embedding and indexing is one trace and many correlation ids. They
 * answer different questions, so both are emitted on every line.
 */

import { randomBytes } from 'node:crypto';

export const TRACEPARENT_HEADER = 'traceparent';
export const TRACESTATE_HEADER = 'tracestate';

/** The only version this parses. Unknown versions are treated as absent. */
const VERSION = '00';
const TRACEPARENT_RE = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

const ALL_ZERO_TRACE = '0'.repeat(32);
const ALL_ZERO_SPAN = '0'.repeat(16);

export interface SpanContext {
  /** 32 lowercase hex characters. */
  readonly traceId: string;
  /** 16 lowercase hex characters — this service's span. */
  readonly spanId: string;
  /** The caller's span, absent when this service started the trace. */
  readonly parentSpanId?: string;
  /** True when the caller asked for this trace to be recorded. */
  readonly sampled: boolean;
}

export function newTraceId(): string {
  return randomBytes(16).toString('hex');
}

export function newSpanId(): string {
  return randomBytes(8).toString('hex');
}

/**
 * Parse an inbound `traceparent`.
 *
 * Returns `undefined` for anything malformed. The header is attacker-controlled
 * input, and the spec requires an unparseable value to be treated as absent —
 * so a bad header starts a NEW trace rather than being repaired. Repairing it
 * would let a caller poison the identifier space with values of their choosing,
 * which is the same reasoning that makes `resolveCorrelationId` discard rather
 * than sanitise.
 *
 * All-zero trace and span ids are invalid per the spec and are rejected: they
 * are the documented "no trace" sentinel, and accepting them would collapse
 * every such request into one indistinguishable trace.
 */
export function parseTraceparent(header: unknown): Omit<SpanContext, 'spanId'> | undefined {
  if (typeof header !== 'string') return undefined;
  const match = TRACEPARENT_RE.exec(header.trim());
  if (match === null) return undefined;

  const [, version, traceId, parentSpanId, flags] = match as unknown as [string, string, string, string, string];
  if (version !== VERSION) return undefined;
  if (traceId === ALL_ZERO_TRACE || parentSpanId === ALL_ZERO_SPAN) return undefined;

  return {
    traceId,
    parentSpanId,
    sampled: (Number.parseInt(flags, 16) & 0x01) === 1,
  };
}

/**
 * Continue an inbound trace, or start one.
 *
 * A fresh span id is minted either way: this service's work is its own span
 * even when it continues someone else's trace. Reusing the caller's span id
 * would make the two indistinguishable in any backend.
 */
export function resolveSpanContext(header: unknown): SpanContext {
  const inbound = parseTraceparent(header);
  if (inbound === undefined) {
    return { traceId: newTraceId(), spanId: newSpanId(), sampled: true };
  }
  return { ...inbound, spanId: newSpanId() };
}

/** Render the header to send to a downstream service. */
export function formatTraceparent(context: SpanContext): string {
  return `${VERSION}-${context.traceId}-${context.spanId}-${context.sampled ? '01' : '00'}`;
}

/**
 * The fields every log line carries (NFR-32).
 *
 * Kept as one function so a log line cannot carry the trace id but not the span
 * id — a partial pair is not joinable, which defeats the purpose.
 */
export function traceFields(context: SpanContext): Record<string, string> {
  return { traceId: context.traceId, spanId: context.spanId };
}
