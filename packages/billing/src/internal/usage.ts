/**
 * Usage metering (FR-156) — Story 1.9.
 *
 * `@wikern/billing` is the sole writer of UsageRecord (AD-9), and is a leaf in
 * the AD-10 write graph: nothing downstream depends on it. That matters
 * operationally as much as architecturally — a metering failure cannot
 * propagate into a product failure, which is what the billing-service-fails
 * runbook requires.
 *
 * ── This story delivers the meter, not the readings ─────────────────────────
 *
 * Storage is counted now because storage exists now. Queries, retrievals and
 * tokens are emitted through this same interface by Stories 5.5 and 7.4, when
 * the subsystems that produce them exist. The interface accepts them today so
 * those stories add a call rather than a schema.
 *
 * ── Counters and gauges are different, and the metric decides which ─────────
 *
 * `queries`, `retrievals` and the token metrics ACCUMULATE within a period.
 * `storage_bytes` is a point-in-time reading and is REPLACED. Adding successive
 * storage readings would produce a number that grows without bound and means
 * nothing; accumulating a gauge is the classic metering bug.
 *
 * The caller does not choose. `recordUsage` resolves the semantics from the
 * metric, so passing the wrong one is not possible.
 */

import type { UnitOfWork } from '@wikern/shared';

export const COUNTER_METRICS = ['queries', 'retrievals', 'tokens_input', 'tokens_output'] as const;
export const GAUGE_METRICS = ['storage_bytes'] as const;

export type CounterMetric = (typeof COUNTER_METRICS)[number];
export type GaugeMetric = (typeof GAUGE_METRICS)[number];
export type UsageMetric = CounterMetric | GaugeMetric;

export const USAGE_METRICS: readonly UsageMetric[] = [...COUNTER_METRICS, ...GAUGE_METRICS];

export function isGauge(metric: UsageMetric): metric is GaugeMetric {
  return (GAUGE_METRICS as readonly string[]).includes(metric);
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

/** UTC day. Local time would make a period boundary depend on server placement. */
export function periodFor(at: Date): string {
  return at.toISOString().slice(0, 10);
}

const COUNTER_SQL = `
  INSERT INTO usage_record (tenant_id, period, metric, quantity)
  VALUES ($1, $2::date, $3, $4)
  ON CONFLICT (tenant_id, period, metric)
  DO UPDATE SET quantity = usage_record.quantity + EXCLUDED.quantity, updated_at = now();
`;

const GAUGE_SQL = `
  INSERT INTO usage_record (tenant_id, period, metric, quantity)
  VALUES ($1, $2::date, $3, $4)
  ON CONFLICT (tenant_id, period, metric)
  DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now();
`;

export interface UsageInput {
  readonly metric: UsageMetric;
  /** Non-negative. Counters add it; gauges are set to it. */
  readonly quantity: number;
  /** Defaults to now. Present so a backfill can attribute to the right day. */
  readonly at?: Date;
}

/**
 * Record usage against the caller's tenant.
 *
 * Takes a {@link UnitOfWork} like `audit` and `emit`, so the reading is
 * attributed to the tenant whose transaction produced it — the tenant id cannot
 * be passed separately and therefore cannot be wrong.
 *
 * @throws {UsageError} for a negative or non-finite quantity. A negative reading
 * is always a bug, and silently clamping it to zero would hide the bug while
 * corrupting the meter.
 */
export async function recordUsage(uow: UnitOfWork, input: UsageInput): Promise<void> {
  if (!Number.isFinite(input.quantity) || input.quantity < 0) {
    throw new UsageError(`quantity must be a non-negative finite number, got ${input.quantity}`);
  }
  if (!Number.isInteger(input.quantity)) {
    throw new UsageError(`quantity must be an integer, got ${input.quantity}`);
  }

  const sql = isGauge(input.metric) ? GAUGE_SQL : COUNTER_SQL;
  await uow.client.query(sql, [uow.tenantId, periodFor(input.at ?? new Date()), input.metric, input.quantity]);
}

export interface UsageTotal {
  readonly metric: UsageMetric;
  readonly quantity: number;
}

interface Queryable {
  query(text: string, values?: readonly unknown[]): Promise<unknown>;
}

/**
 * Usage for a tenant over a period, per metric.
 *
 * Counters are summed across days; the gauge takes its LATEST value in the
 * range. Summing a gauge over 30 days reports thirty times the storage actually
 * held, which is the kind of number that reaches an invoice before anyone
 * checks it.
 */
export async function usageForPeriod(
  client: Queryable,
  tenantId: string,
  from: Date,
  to: Date,
): Promise<UsageTotal[]> {
  const result = (await client.query(
    `SELECT metric,
            CASE WHEN metric = ANY($4::text[])
                 THEN (SELECT g.quantity FROM usage_record g
                        WHERE g.tenant_id = u.tenant_id AND g.metric = u.metric
                          AND g.period BETWEEN $2::date AND $3::date
                        ORDER BY g.period DESC LIMIT 1)
                 ELSE sum(u.quantity)
            END AS quantity
       FROM usage_record u
      WHERE u.tenant_id = $1 AND u.period BETWEEN $2::date AND $3::date
      GROUP BY u.tenant_id, u.metric
      ORDER BY u.metric;`,
    [tenantId, periodFor(from), periodFor(to), [...GAUGE_METRICS]],
  )) as { rows: Array<{ metric: UsageMetric; quantity: string }> };

  return result.rows.map((r) => ({ metric: r.metric, quantity: Number(r.quantity) }));
}

/**
 * Measure storage actually held by a tenant, and record it.
 *
 * Uses `pg_column_size` over the tenant's own rows rather than table-level
 * statistics: table statistics are per table, not per tenant, and this platform
 * is multi-tenant by row. An approximation attributed to the wrong tenant is
 * worse than no reading.
 *
 * Runs as the WORKER, which holds BYPASSRLS — measuring every tenant from a
 * request-path connection is impossible by design (AD-6), and correctly so.
 */
const STORAGE_SQL = `
  SELECT tenant_id, sum(bytes)::bigint AS bytes FROM (
    SELECT tenant_id, sum(pg_column_size(o.*))::bigint AS bytes FROM organizations o GROUP BY tenant_id
    UNION ALL
    SELECT tenant_id, sum(pg_column_size(a.*))::bigint FROM audit_event a GROUP BY tenant_id
    UNION ALL
    SELECT tenant_id, sum(pg_column_size(b.*))::bigint FROM outbox b GROUP BY tenant_id
  ) parts
  GROUP BY tenant_id;
`;

export interface StorageReading {
  readonly tenantId: string;
  readonly bytes: number;
}

export async function measureStorage(client: Queryable): Promise<StorageReading[]> {
  const result = (await client.query(STORAGE_SQL)) as {
    rows: Array<{ tenant_id: string; bytes: string }>;
  };
  return result.rows.map((r) => ({ tenantId: r.tenant_id, bytes: Number(r.bytes) }));
}
