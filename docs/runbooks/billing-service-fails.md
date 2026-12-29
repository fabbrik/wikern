# Billing service fails

**§9.8 mode 16 · NOT reachable today — Epic 8 · Specification of intended behaviour**

## Expected behaviour when built

- **Never block product operation.** Refusing service because metering is down converts a revenue
  inconvenience into a customer outage.
- Usage records buffer durably and reconcile on recovery. AD-10 already makes `billing` a leaf with no
  downstream write dependencies, so this failure cannot propagate.
- Usage records contain no customer content (FR-156).
- Under-billing during an outage is the acceptable failure; over-billing is not, so reconciliation
  must be idempotent per usage record.

## Related
AD-10 · FR-156 · NFR-12
