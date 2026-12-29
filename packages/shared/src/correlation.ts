/**
 * Correlation IDs (NFR-32).
 *
 * One id per request, attached to every log line, every error body, and every
 * downstream call — including model calls. It is what lets an operator follow a
 * single request through the whole system, and it is what a user quotes to
 * support when FR-212's deliberately uninformative error gives them nothing else.
 *
 * SECURITY: an inbound value is validated before use. An unvalidated header ends
 * up in every log line for that request, which is both a log-injection vector and
 * a way for a caller to make searches collide with a value they chose.
 *
 * The id is per REQUEST and carries no information about the resource, which is
 * why it is safe to return in an FR-212-uniform error body. Never derive it from
 * the resource — that would turn it into the side channel the uniformity closes.
 */

import { newId } from './ids.ts';

export const CORRELATION_HEADER = 'x-correlation-id';

/** UUID shape. Deliberately strict: anything else is discarded rather than sanitised. */
const CORRELATION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidCorrelationId(value: unknown): value is string {
  return typeof value === 'string' && CORRELATION_RE.test(value);
}

/**
 * Propagate a well-formed inbound id, otherwise mint a fresh one.
 *
 * Never sanitises a malformed value — a partially-cleaned attacker-controlled
 * string is still attacker-influenced. Discard and replace.
 */
export function resolveCorrelationId(inbound: unknown): string {
  return isValidCorrelationId(inbound) ? inbound : newId();
}
