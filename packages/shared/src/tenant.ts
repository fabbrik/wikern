/**
 * Tenant context for row-level security.
 *
 * AD-5: a single `tenant_id` RLS policy enforces tenant isolation. The policy
 * reads the tenant from a transaction-local GUC; this module is the only place
 * that GUC is written, and the only place its name appears.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE HIGHEST-RISK DETAIL IN THIS FILE
 *
 * The context MUST be transaction-local, never session-level.
 *
 * `SET` is session-scoped. With any pooler in transaction mode, the connection
 * returns to the pool still carrying the previous request's tenant, and the next
 * request inherits it — a cross-tenant data breach produced by one keyword, and
 * one that passes every test written against a single tenant.
 *
 * `set_config(name, value, true)` is the parameterised equivalent of `SET LOCAL`:
 * the third argument is `is_local`. It is used instead of literal `SET LOCAL`
 * because `SET` does not accept bind parameters, so a literal form would require
 * interpolating the tenant id into SQL text.
 *
 * A further trap: `SET LOCAL` outside a transaction is a silent no-op that only
 * raises a warning. The policy would then see no context and every query would
 * return zero rows — which fails closed, but reads as a bug, and the tempting
 * "fix" is to switch to session-level `SET`. That is why {@link withTenant}
 * owns the transaction rather than trusting callers to open one.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * WHY A POOL IS HANDLED SEPARATELY
 *
 * A pool assigns a connection per query and releases it after each one. Passing a
 * pool to a naive implementation would let `BEGIN`, `set_config`, the caller's
 * query and `COMMIT` land on four different connections: the tenant context set
 * on a connection that never runs the query, and the `BEGIN` connection returned
 * to the pool holding an open transaction. It fails non-deterministically, which
 * is worse to debug than failing outright. So the pool overload checks out one
 * dedicated connection for the whole unit of work and releases it in `finally`.
 */

/** GUC read by the `tenant_isolation` policy. Changing this changes every policy. */
export const TENANT_GUC = 'app.tenant_id';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

declare const SCOPE_BRAND: unique symbol;

export class TenantContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantContextError';
  }
}

/** A single dedicated connection. Every query issued on it hits the same session. */
export interface Queryable {
  query(sql: string, values?: readonly unknown[]): Promise<unknown>;
}

/** A connection checked out of a pool, which must be returned. */
export interface PoolClientLike extends Queryable {
  release(err?: unknown): void;
}

/**
 * A connection inside an open transaction. Carries no tenant context.
 *
 * Exists so helpers that must run transactionally — but are not tenant-scoped,
 * like the dispatcher's consumer callbacks — can require proof of a transaction
 * in the TYPE rather than trusting a doc comment. Constructed only by
 * {@link withTransaction} and {@link withTenant}.
 */
export interface TransactionScope {
  readonly client: Queryable;
  readonly [SCOPE_BRAND]: true;
}

/**
 * A unit of work: one connection, inside one transaction, with one tenant context.
 *
 * Only {@link withTenant} constructs these. `emit()` and every repository require
 * one, which makes "I forgot to open a transaction" a TYPE error rather than a
 * runtime surprise — and removes any need to interrogate the database about
 * whether a transaction is in progress.
 */
export interface UnitOfWork extends TransactionScope {
  readonly tenantId: string;
}

/** A pool. Detected structurally so `pg` stays out of this package's types. */
export interface PoolLike {
  connect(): Promise<PoolClientLike>;
  readonly idleCount: number;
  readonly totalCount: number;
}

function isPool(target: Queryable | PoolLike): target is PoolLike {
  return (
    typeof (target as PoolLike).connect === 'function' &&
    'idleCount' in target &&
    'totalCount' in target
  );
}

/**
 * Connections currently inside a `withTenant` call.
 *
 * A nested call would issue a second `BEGIN` — which Postgres only *warns* about —
 * and its `COMMIT` would close the OUTER transaction. The outer scope would then
 * silently lose its tenant context, reads would fail closed and look like a bug,
 * and writes would execute outside the transaction the caller believes they are in.
 * Rejecting nesting outright is safer than emulating it with savepoints, which
 * would make the failure quieter rather than louder.
 */
const active = new WeakSet<object>();

function makeScope(client: Queryable, tenantId: string): UnitOfWork {
  return { client, tenantId } as UnitOfWork;
}

/**
 * Run `fn` in a transaction WITHOUT a tenant context.
 *
 * For work that legitimately spans tenants — the outbox dispatcher, projection
 * rebuilds — where the caller holds an RLS-bypassing credential. Tenant-scoped
 * work must use {@link withTenant} instead.
 */
export async function withTransaction<T>(
  client: Queryable,
  fn: (tx: TransactionScope) => Promise<T>,
): Promise<T> {
  await client.query('BEGIN');
  try {
    const result = await fn({ client } as TransactionScope);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}

async function runWithTenant<T>(
  client: Queryable,
  tenantId: string,
  fn: (uow: UnitOfWork) => Promise<T>,
): Promise<T> {
  if (active.has(client)) {
    throw new TenantContextError(
      'withTenant is already active on this connection. Nesting would commit the outer ' +
        'transaction and silently drop its tenant context. Restructure so one unit of work ' +
        'opens one scope, or check out a second connection.',
    );
  }

  active.add(client);
  await client.query('BEGIN');
  try {
    // third argument `true` === is_local === SET LOCAL semantics
    await client.query('SELECT set_config($1, $2, true);', [TENANT_GUC, tenantId]);
    const result = await fn(makeScope(client, tenantId));
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    active.delete(client);
  }
}

/**
 * Run `fn` inside a transaction with the tenant context set.
 *
 * Accepts either a dedicated connection or a pool. Given a pool, one connection is
 * checked out for the whole unit of work and released in `finally`.
 *
 * `fn` receives a {@link UnitOfWork}. Issue queries on `uow.client` — with a pool,
 * querying the pool directly would take a DIFFERENT connection with no tenant
 * context, and `emit()` would not be in your transaction.
 *
 * @throws {TenantContextError} if `tenantId` is not a well-formed UUID (validated
 * before it reaches SQL), or if a scope is already active on this connection.
 */
export async function withTenant<T>(
  target: Queryable | PoolLike,
  tenantId: string,
  fn: (uow: UnitOfWork) => Promise<T>,
): Promise<T> {
  if (!UUID_RE.test(tenantId)) {
    throw new TenantContextError(`tenant id is not a well-formed UUID: "${tenantId}"`);
  }

  if (isPool(target)) {
    const client = await target.connect();
    try {
      return await runWithTenant(client, tenantId, fn);
    } finally {
      client.release();
    }
  }

  return runWithTenant(target, tenantId, fn);
}
