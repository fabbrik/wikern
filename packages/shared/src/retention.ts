/**
 * The audit retention floor (FR-228).
 *
 * A product-enforced minimum that a tenant may raise but never lower. Named ONCE,
 * here, and referenced from the application, the migration, and the tests — a
 * drift between two copies of this number is worse than either alone.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY 400 DAYS — ratified 2026-08-06 (OQ-17)
 *
 * The decisive constraint is internal, not regulatory: UJ-4 is "the auditor who
 * arrives eleven months later", and that journey must work against the DEFAULT,
 * not require a tenant to have configured upward. 400 days covers twelve months
 * plus a month of reporting lag, with leap-year slack, and spans a full SOC 2
 * Type II observation window.
 *
 * Deliberately BELOW HIPAA's six-year and SOX's seven-year horizons: those are
 * ENT concerns (FR-196, FR-198), and a seven-year floor would impose
 * financial-services storage cost on every free-tier tenant. The floor is a
 * MINIMUM, not a policy — FR-28 lets regulated tenants configure upward, and
 * FR-228 forbids configuring downward.
 *
 * Reasoned, not legally reviewed. Warrants the same sign-off as OQ-14 and OQ-16.
 * ─────────────────────────────────────────────────────────────────────────────
 */

export const RETENTION_FLOOR_DAYS = 400;

export class RetentionFloorError extends Error {
  readonly requestedDays: number;
  readonly floorDays: number;

  constructor(requestedDays: number) {
    super(
      `retention of ${requestedDays} days is below the product-enforced floor of ` +
        `${RETENTION_FLOOR_DAYS} days (FR-228). Retention is configurable UPWARD ONLY: no ` +
        `configuration change may destroy evidence the product is sold on.`,
    );
    this.name = 'RetentionFloorError';
    this.requestedDays = requestedDays;
    this.floorDays = RETENTION_FLOOR_DAYS;
  }
}

/** @throws {RetentionFloorError} for anything below the floor. */
export function assertAtOrAboveFloor(days: number): void {
  if (!Number.isInteger(days) || days < RETENTION_FLOOR_DAYS) {
    throw new RetentionFloorError(days);
  }
}
