/**
 * The seam every module's repository will sit behind.
 *
 * AD-4: "All data access flows through one repository layer that requires it" —
 * `it` being the effective permission set. That full requirement is **Story 3.1**,
 * where the Permission Service is built. This file establishes only the seam, so
 * that no module invents its own data-access entry point first and has to be
 * retrofitted later.
 *
 * What exists now: tenant scoping (Story 1.2).
 * What arrives in Story 3.1: the effective permission set as a required argument,
 * replacing `TenantScope` with the richer type. Callers written against this
 * interface change in one place.
 */

import { withTenant, type Queryable, type UnitOfWork } from './tenant.ts';

/** The tenant a unit of work executes under. Widened to the effective permission set in Story 3.1. */
export interface TenantScope {
  readonly tenantId: string;
}

/**
 * Run a unit of work under a tenant scope.
 *
 * Every read and write of tenant data goes through here. Callers never open
 * their own transaction and never set the tenant context themselves — that is
 * what keeps the session-scoped mistake impossible rather than merely discouraged.
 */
export async function withScope<T>(
  client: Queryable,
  scope: TenantScope,
  work: (uow: UnitOfWork) => Promise<T>,
): Promise<T> {
  return withTenant(client, scope.tenantId, work);
}
