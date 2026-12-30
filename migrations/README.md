# Migrations

Forward-only. Applied by `pnpm db:migrate`. The development Compose stack runs a separate `migrate` service before starting the API, web check, and worker. Starting the worker directly does not apply these migrations.

## Rules

1. **Never edit a migration that has shipped.** Once a file has been applied
   anywhere, its content is fixed. `schema_migrations` records the filename, not
   a hash — editing a shipped file changes the schema for new environments while
   leaving existing ones untouched, and nothing detects the divergence.
2. **Correct forward, with a compensating migration.** To undo `0002`, add
   `0003_revert_something.sql` that reverses it. There is no `down` step.
3. **Every table is tenant-scoped and RLS-protected.** `tenant_id` column,
   `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY`, and a policy.
   `pnpm check:architecture` fails the build if any of the four is missing —
   the convention is enforced, not documented (AD-5).
4. **Run as the worker role.** Migrations execute as `wikern_worker`, which holds
   `BYPASSRLS` and `CREATE`. `wikern_app` deliberately has neither.

## Compensating migration example

Reverting the index added in `0002`:

```sql
-- 0003_drop_organizations_created_at_index.sql
-- Compensates: 0002_tenant_baseline.sql
-- Reason: <why>
DROP INDEX IF EXISTS organizations_tenant_id_idx;
```

The original `0002` stays exactly as it was. History is additive.

## Concurrency

The runner takes a `pg_advisory_lock` for the whole run, so multiple worker
replicas starting together cannot race: one applies, the others observe the
migration as already applied. Verified under contention — see Story 1.1.
