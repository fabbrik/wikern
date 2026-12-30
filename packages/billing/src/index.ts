/**
 * @wikern/billing — public interface.
 *
 * Sole writer (AD-9) of: UsageRecord, Subscription.
 *
 * A LEAF in the AD-10 write graph: nothing downstream depends on it. That is an
 * operational property as much as an architectural one — a metering failure
 * cannot propagate into a product failure, which is exactly what the
 * billing-service-fails runbook requires.
 *
 * Only this file is exported. Implementation lives in ./internal and is not
 * reachable from other packages — see package.json "exports".
 */
export const MODULE_NAME = 'billing' as const;

export {
  COUNTER_METRICS,
  GAUGE_METRICS,
  USAGE_METRICS,
  UsageError,
  isGauge,
  measureStorage,
  periodFor,
  recordUsage,
  usageForPeriod,
  type CounterMetric,
  type GaugeMetric,
  type StorageReading,
  type UsageInput,
  type UsageMetric,
  type UsageTotal,
} from './internal/usage.ts';

export { meterStorageOnce, type MeteringResult } from './internal/metering-job.ts';
