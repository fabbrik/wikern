/**
 * Metrics (NFR-33) — a minimal Prometheus-compatible registry.
 *
 * ── Why this is hand-written rather than `prom-client` ──────────────────────
 *
 * The exposition format is a few lines of text and the two instrument types
 * this platform needs are a counter and a histogram. Against that, a dependency
 * on the critical path of every request is a supply-chain surface (NFR-22) and a
 * thing to keep current. If a third instrument type or exemplars are ever
 * needed, swapping to prom-client is a contained change behind this module.
 *
 * ── Why metrics matter more here than usual ─────────────────────────────────
 *
 * Four NFRs are written with the verb *measure*: NFR-1/2/3 (latency targets),
 * NFR-10 (99.5% availability), NFR-41 (revocation within 60 seconds "measured
 * and alerted"), NFR-4 (per-stage attribution). A test cannot assert a
 * measurement the system does not emit, so until this module existed those
 * requirements were unverifiable for reasons that had nothing to do with test
 * design. This is the seam that makes them assertable.
 *
 * ── NFR-24 applies to metric labels ─────────────────────────────────────────
 *
 * Labels are unbounded-cardinality attack surface AND a content-leak path: a
 * label carrying a page title or a query string publishes content to whatever
 * scrapes /metrics. Label VALUES are therefore restricted to a conservative
 * character set, and anything else is rejected rather than sanitised — silently
 * accepting a mangled value would hide the mistake.
 *
 * Route labels use the TEMPLATE (`/organizations/:id`), never the resolved path,
 * so identifiers never become label values.
 */

/** Conservative: identifiers, paths, HTTP verbs, status codes. */
const LABEL_VALUE_RE = /^[A-Za-z0-9_:./-]{0,120}$/;
const LABEL_NAME_RE = /^[a-z_][a-z0-9_]*$/;

export class MetricLabelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MetricLabelError';
  }
}

export type Labels = Readonly<Record<string, string>>;

function assertLabels(labels: Labels): void {
  for (const [name, value] of Object.entries(labels)) {
    if (!LABEL_NAME_RE.test(name)) {
      throw new MetricLabelError(`metric label name ${JSON.stringify(name)} is not a valid identifier`);
    }
    if (!LABEL_VALUE_RE.test(value)) {
      throw new MetricLabelError(
        `metric label ${name} has a value that is not permitted — labels must not carry content (NFR-24) ` +
          `or unbounded identifiers`,
      );
    }
  }
}

/** Stable key so the same label set always lands in the same series. */
function seriesKey(labels: Labels): string {
  const entries = Object.entries(labels).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return entries.map(([k, v]) => `${k}="${v}"`).join(',');
}

interface Series {
  readonly labels: Labels;
  value: number;
}

export class Counter {
  readonly name: string;
  readonly help: string;
  private readonly series = new Map<string, Series>();

  constructor(name: string, help: string) {
    this.name = name;
    this.help = help;
  }

  inc(labels: Labels = {}, amount = 1): void {
    assertLabels(labels);
    const key = seriesKey(labels);
    const existing = this.series.get(key);
    if (existing === undefined) this.series.set(key, { labels, value: amount });
    else existing.value += amount;
  }

  get(labels: Labels = {}): number {
    return this.series.get(seriesKey(labels))?.value ?? 0;
  }

  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const [key, s] of this.series) {
      lines.push(key.length > 0 ? `${this.name}{${key}} ${s.value}` : `${this.name} ${s.value}`);
    }
    return lines.join('\n');
  }

  reset(): void {
    this.series.clear();
  }
}

/**
 * Cumulative histogram.
 *
 * Buckets are in SECONDS, matching Prometheus convention, and are chosen around
 * the NFR targets that matter: 0.3 and 0.5 bracket NFR-3's read p95, 0.8 is
 * NFR-1's search target, 1.5 and 2.5 bracket NFR-2's retrieval budget. Buckets
 * placed at the thresholds you actually care about are what make a p95 question
 * answerable without a full quantile estimator.
 */
export const DEFAULT_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.3, 0.5, 0.8, 1.5, 2.5, 5, 10] as const;

interface HistogramSeries {
  readonly labels: Labels;
  readonly counts: number[];
  sum: number;
  count: number;
}

export class Histogram {
  readonly name: string;
  readonly help: string;
  readonly buckets: readonly number[];
  private readonly series = new Map<string, HistogramSeries>();

  constructor(name: string, help: string, buckets: readonly number[] = DEFAULT_BUCKETS) {
    this.name = name;
    this.help = help;
    this.buckets = buckets;
  }

  observe(seconds: number, labels: Labels = {}): void {
    assertLabels(labels);
    const key = seriesKey(labels);
    let s = this.series.get(key);
    if (s === undefined) {
      s = { labels, counts: new Array(this.buckets.length).fill(0), sum: 0, count: 0 };
      this.series.set(key, s);
    }
    s.sum += seconds;
    s.count += 1;
    for (let i = 0; i < this.buckets.length; i += 1) {
      if (seconds <= this.buckets[i]!) s.counts[i] = (s.counts[i] ?? 0) + 1;
    }
  }

  /**
   * The share of observations at or below a threshold.
   *
   * Deliberately NOT an interpolated quantile: with bucket boundaries placed at
   * the NFR thresholds, "what fraction met the target" is the question those
   * NFRs actually ask, and it is exact rather than estimated.
   */
  fractionWithin(seconds: number, labels: Labels = {}): number {
    // Validated BEFORE the empty-series shortcut. The other order answers an
    // invalid question with "100% compliant" whenever no data has been
    // observed yet — which is exactly when someone is most likely to trust it.
    const index = this.buckets.indexOf(seconds);
    if (index === -1) throw new MetricLabelError(`${seconds}s is not a bucket boundary of ${this.name}`);

    const s = this.series.get(seriesKey(labels));
    if (s === undefined || s.count === 0) return 1;
    return (s.counts[index] ?? 0) / s.count;
  }

  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const [key, s] of this.series) {
      const prefix = key.length > 0 ? `${key},` : '';
      for (let i = 0; i < this.buckets.length; i += 1) {
        lines.push(`${this.name}_bucket{${prefix}le="${this.buckets[i]}"} ${s.counts[i]}`);
      }
      lines.push(`${this.name}_bucket{${prefix}le="+Inf"} ${s.count}`);
      lines.push(key.length > 0 ? `${this.name}_sum{${key}} ${s.sum}` : `${this.name}_sum ${s.sum}`);
      lines.push(key.length > 0 ? `${this.name}_count{${key}} ${s.count}` : `${this.name}_count ${s.count}`);
    }
    return lines.join('\n');
  }

  reset(): void {
    this.series.clear();
  }
}

/** The process-wide registry. */
class Registry {
  private readonly instruments: Array<Counter | Histogram> = [];

  counter(name: string, help: string): Counter {
    const c = new Counter(name, help);
    this.instruments.push(c);
    return c;
  }

  histogram(name: string, help: string, buckets?: readonly number[]): Histogram {
    const h = new Histogram(name, help, buckets);
    this.instruments.push(h);
    return h;
  }

  render(): string {
    return `${this.instruments.map((i) => i.render()).join('\n')}\n`;
  }

  resetAll(): void {
    for (const i of this.instruments) i.reset();
  }
}

export const registry = new Registry();

// ── The RED baseline (rate, errors, duration) ───────────────────────────────
//
// `route` is the TEMPLATE, never the resolved path: `/organizations/:id` rather
// than `/organizations/<uuid>`. Resolved paths would make every identifier a new
// time series — unbounded cardinality, and identifiers published to whatever
// scrapes this endpoint.

export const httpRequests = registry.counter(
  'wikern_http_requests_total',
  'HTTP requests by method, route template and status class.',
);

export const httpDuration = registry.histogram(
  'wikern_http_request_duration_seconds',
  'HTTP request duration. Buckets bracket the NFR-1/2/3 latency targets.',
);

export const dependencyFailures = registry.counter(
  'wikern_dependency_failures_total',
  'Failed calls to a dependency, by name — the numerator for NFR-10 availability.',
);

/**
 * Status CLASS, not the exact code.
 *
 * FR-212 requires an absent resource and a forbidden one to be
 * indistinguishable. Both are 404 today, so exact codes are not currently a
 * leak — but a metrics endpoint that distinguished them would reintroduce
 * through the side door exactly what the timing floor closes at the front.
 */
export function statusClass(status: number): string {
  return `${Math.floor(status / 100)}xx`;
}
