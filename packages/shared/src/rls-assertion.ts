/**
 * Startup assertion: the request path cannot bypass row-level security.
 *
 * AD-6 requires the RLS-bypassing credential to be unreachable from request
 * paths. `packages/shared/src/config.ts` already refuses to hand an `api` or
 * `web` process the worker credential. This module closes the other half: it
 * proves the credential the process *did* receive is genuinely constrained,
 * rather than trusting that the right connection string was supplied.
 *
 * Two independent checks, deliberately. Metadata can be misread; behaviour
 * cannot. Either alone has a failure mode the other covers.
 */

import { TENANT_GUC, type Queryable } from './tenant.ts';

export class RlsAssertionError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(
      // Deliberately generic: this error covers both "the credential can bypass
      // RLS" and "enforcement could not be verified at all". A headline claiming
      // the former would misdescribe the latter.
      `Row-level security could not be confirmed for the request path — refusing to start.\n` +
        problems.map((p) => `  - ${p}`).join('\n') +
        `\n\nAD-6 requires the RLS-bypassing credential to be unreachable from request paths.\n` +
        `The request path must use wikern_app (NOBYPASSRLS, not superuser), never wikern_worker.`,
    );
    this.name = 'RlsAssertionError';
    this.problems = problems;
  }
}

interface PrivilegeRow {
  can_bypass: boolean | null;
  is_super: boolean | null;
  is_superuser_setting: string;
  who: string;
}

/**
 * Check 1 — role metadata, across the whole membership chain.
 *
 * Reading `rolbypassrls` for `current_user` alone is not enough: BYPASSRLS can
 * arrive through role membership. `pg_has_role(..., 'USAGE')` covers every role
 * whose privileges this session actually holds.
 */
const PRIVILEGE_SQL = `
  SELECT
    bool_or(r.rolbypassrls)            AS can_bypass,
    bool_or(r.rolsuper)                AS is_super,
    current_setting('is_superuser')    AS is_superuser_setting,
    current_user                       AS who
  FROM pg_roles r
  WHERE pg_has_role(current_user, r.oid, 'USAGE');
`;

/**
 * Check 2 — empirical probe.
 *
 * With no tenant context set, a policy-protected table must yield zero rows.
 * A role that bypasses RLS returns rows here regardless of what the catalog
 * says. This is the check that survives a misread of the metadata.
 *
 * Runs in its own transaction so any GUC state is discarded either way.
 */
const PROBE_SQL = `SELECT count(*)::int AS visible FROM organizations;`;

export async function assertCannotBypassRls(client: Queryable): Promise<void> {
  const problems: string[] = [];

  const privileges = (await client.query(PRIVILEGE_SQL)) as { rows: PrivilegeRow[] };
  const row = privileges.rows[0];

  if (row === undefined) {
    throw new RlsAssertionError(['could not read role privileges from pg_roles']);
  }

  if (row.can_bypass === true) {
    problems.push(
      `role "${row.who}" holds BYPASSRLS, directly or through role membership`,
    );
  }
  if (row.is_super === true) {
    problems.push(`role "${row.who}" is a superuser, or inherits from one — superusers bypass RLS implicitly`);
  }
  if (row.is_superuser_setting !== 'off') {
    problems.push(`session reports is_superuser = "${row.is_superuser_setting}", expected "off"`);
  }

  // Empirical probe. Deliberately performed even when the metadata looks correct.
  await client.query('BEGIN');
  try {
    // Ensure no tenant context is in effect for the probe.
    await client.query('SELECT set_config($1, NULL, true);', [TENANT_GUC]);
    const probe = (await client.query(PROBE_SQL)) as { rows: Array<{ visible: number }> };
    const visible = probe.rows[0]?.visible ?? 0;
    if (visible > 0) {
      problems.push(
        `with no tenant context set, ${visible} row(s) of "organizations" were visible — ` +
          `row-level security is not being enforced for this credential`,
      );
    }
  } catch (error) {
    // 42P01 = undefined_table. The probe target does not exist yet, which means
    // migrations have not run. Report it as an actionable instruction rather than
    // letting a raw driver stack trace escape — a fresh clone hits this path.
    if ((error as { code?: string }).code === '42P01') {
      problems.push(
        'table "organizations" does not exist, so RLS enforcement could not be verified — ' +
          'run `pnpm db:migrate` before starting the request path',
      );
    } else {
      throw error;
    }
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
  }

  if (problems.length > 0) throw new RlsAssertionError(problems);
}
