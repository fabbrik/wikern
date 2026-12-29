/**
 * Story 1.8 — the observability baseline (NFR-32, NFR-33).
 *
 * Four NFRs are written with the verb *measure* (NFR-1/2/3 latency, NFR-10
 * availability, NFR-41 revocation, NFR-4 attribution). None could be asserted
 * before this existed, so these tests are about whether the emitted values are
 * trustworthy enough to build those assertions on.
 */
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  Counter,
  Histogram,
  MetricLabelError,
  formatTraceparent,
  newSpanId,
  newTraceId,
  parseTraceparent,
  resolveSpanContext,
  statusClass,
  traceFields,
} from '../../packages/shared/src/index.ts';

// --- metrics ---------------------------------------------------------------

let counter: Counter;
let histogram: Histogram;
beforeEach(() => {
  counter = new Counter('test_total', 'help');
  histogram = new Histogram('test_seconds', 'help');
});

test('a counter accumulates per label set, not globally', () => {
  counter.inc({ route: '/a' });
  counter.inc({ route: '/a' });
  counter.inc({ route: '/b' });
  assert.equal(counter.get({ route: '/a' }), 2);
  assert.equal(counter.get({ route: '/b' }), 1);
});

test('label ORDER does not create a second time series', () => {
  // A naive key built from insertion order silently doubles every series.
  counter.inc({ method: 'GET', route: '/a' });
  counter.inc({ route: '/a', method: 'GET' });
  assert.equal(counter.get({ method: 'GET', route: '/a' }), 2);
});

test('a label carrying content is REFUSED, not sanitised (NFR-24)', () => {
  // /metrics is typically unauthenticated. A label holding a page title or a
  // query string publishes content to whatever scrapes it.
  assert.throws(() => counter.inc({ route: 'How do I reset a customer password?' }), MetricLabelError);
  assert.throws(() => counter.inc({ route: 'a'.repeat(200) }), MetricLabelError);
  assert.throws(() => counter.inc({ 'Not-A-Name': 'x' }), MetricLabelError);
});

test('a route TEMPLATE is a valid label — the resolved path is what must not be used', () => {
  assert.doesNotThrow(() => counter.inc({ route: '/api/v1/organizations/:id', method: 'GET', status: '2xx' }));
});

test('the histogram answers the question the NFRs actually ask', () => {
  // "What fraction met the target" is exact at a bucket boundary, where an
  // interpolated quantile would be an estimate.
  for (const s of [0.1, 0.2, 0.4, 0.45, 2.0]) histogram.observe(s, { route: '/a' });
  assert.equal(histogram.fractionWithin(0.5, { route: '/a' }), 0.8, '4 of 5 within 500ms');
  assert.equal(histogram.fractionWithin(0.3, { route: '/a' }), 0.4);
});

test('NFR-3 has a bucket boundary at its threshold', () => {
  // A histogram whose buckets miss the target cannot answer whether the target
  // was met, which is the only question it exists to answer.
  assert.ok(histogram.buckets.includes(0.5), 'NFR-3 read p95 is 500ms');
  assert.ok(histogram.buckets.includes(0.8), 'NFR-1 search p95 is 800ms');
  assert.ok(histogram.buckets.includes(2.5), 'NFR-2 retrieval budget is 2500ms');
});

test('fractionWithin refuses a threshold that is not a bucket boundary', () => {
  // Silently returning the next bucket up would report a better number than the
  // data supports.
  assert.throws(() => histogram.fractionWithin(0.42), MetricLabelError);
});

test('an empty histogram reports full compliance rather than dividing by zero', () => {
  assert.equal(histogram.fractionWithin(0.5), 1);
});

test('the exposition format is parseable Prometheus text', () => {
  counter.inc({ route: '/a' }, 3);
  const text = counter.render();
  assert.match(text, /^# HELP test_total help$/m);
  assert.match(text, /^# TYPE test_total counter$/m);
  assert.match(text, /^test_total\{route="\/a"\} 3$/m);
});

test('a histogram renders cumulative buckets plus +Inf, sum and count', () => {
  histogram.observe(0.4, { route: '/a' });
  histogram.observe(2.0, { route: '/a' });
  const text = histogram.render();
  assert.match(text, /test_seconds_bucket\{route="\/a",le="0.5"\} 1/);
  assert.match(text, /test_seconds_bucket\{route="\/a",le="2.5"\} 2/);
  assert.match(text, /test_seconds_bucket\{route="\/a",le="\+Inf"\} 2/);
  assert.match(text, /test_seconds_count\{route="\/a"\} 2/);
});

test('status CLASS is exposed, never the exact code', () => {
  // FR-212 makes absent and forbidden indistinguishable. A metric that
  // separated 403 from 404 would reopen through the side door what the timing
  // floor closes at the front.
  assert.equal(statusClass(404), '4xx');
  assert.equal(statusClass(403), '4xx');
  assert.equal(statusClass(500), '5xx');
});

// --- trace context ---------------------------------------------------------

test('a valid traceparent is continued, with a NEW span for this service', () => {
  const traceId = newTraceId();
  const parentSpanId = newSpanId();
  const span = resolveSpanContext(`00-${traceId}-${parentSpanId}-01`);

  assert.equal(span.traceId, traceId, 'the trace must be continued, not restarted');
  assert.equal(span.parentSpanId, parentSpanId);
  assert.notEqual(span.spanId, parentSpanId, "this service's work is its own span");
  assert.equal(span.sampled, true);
});

test('a MALFORMED traceparent starts a new trace rather than being repaired', () => {
  // Attacker-controlled input. Repairing it would let a caller choose
  // identifiers — the same reasoning that makes resolveCorrelationId discard
  // rather than sanitise.
  for (const bad of ['', 'garbage', '00-tooshort-0000000000000000-01', 'zz-' + 'a'.repeat(32) + '-' + 'b'.repeat(16) + '-01']) {
    const span = resolveSpanContext(bad);
    assert.match(span.traceId, /^[0-9a-f]{32}$/);
    assert.equal(span.parentSpanId, undefined, 'a rejected header must leave no parent');
  }
});

test('the all-zero sentinels are rejected', () => {
  // Per spec these mean "no trace". Accepting them would collapse every such
  // request into one indistinguishable trace.
  assert.equal(parseTraceparent(`00-${'0'.repeat(32)}-${'b'.repeat(16)}-01`), undefined);
  assert.equal(parseTraceparent(`00-${'a'.repeat(32)}-${'0'.repeat(16)}-01`), undefined);
});

test('an unknown version is treated as absent', () => {
  assert.equal(parseTraceparent(`01-${'a'.repeat(32)}-${'b'.repeat(16)}-01`), undefined);
});

test('a formatted traceparent round-trips', () => {
  const span = resolveSpanContext(undefined);
  const parsed = parseTraceparent(formatTraceparent(span));
  assert.ok(parsed);
  assert.equal(parsed.traceId, span.traceId);
  assert.equal(parsed.parentSpanId, span.spanId, "our span becomes the downstream's parent");
});

test('the sampled flag survives a round trip in both states', () => {
  const base = resolveSpanContext(undefined);
  assert.equal(parseTraceparent(formatTraceparent({ ...base, sampled: false }))?.sampled, false);
  assert.equal(parseTraceparent(formatTraceparent({ ...base, sampled: true }))?.sampled, true);
});

test('log fields always carry BOTH ids — a partial pair is unjoinable', () => {
  const fields = traceFields(resolveSpanContext(undefined));
  assert.deepEqual(Object.keys(fields).sort(), ['spanId', 'traceId']);
});

test('trace ids are unique across calls', () => {
  const ids = new Set(Array.from({ length: 500 }, () => newTraceId()));
  assert.equal(ids.size, 500);
});
