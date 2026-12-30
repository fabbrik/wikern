/**
 * Architecture conformance check — runs in CI, fails the build.
 *
 * Enforces three rules that are cheap to state and expensive to discover later:
 *
 *  1. AD-10 — write-dependencies flow one way. Only the edges listed in
 *     ALLOWED_EDGES may exist. `audit` is the only leaf. A wanted back-edge
 *     means the boundary is wrong, so it fails the build rather than being
 *     discussed in review.
 *  2. No import cycles between packages, at any depth.
 *  3. NFR-34 — `process.env` is read only in packages/shared/src/config.ts.
 *  4. AD-5 — every table created by a migration carries tenant_id, enables AND
 *     forces row-level security, and has a policy. A new table without these is
 *     a silent tenant-isolation hole, so the convention is enforced rather than
 *     documented.
 *
 * Deliberately dependency-free: it uses only the Node standard library.
 * typescript-eslint cannot run against TypeScript 7 (peer range <6.1.0), so
 * anything that needed a lint plugin here would be blocked on Story 0.6's
 * toolchain decision. This check has no such dependency and works today.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

const REPO_ROOT = new URL('../../', import.meta.url).pathname;
const PACKAGES_DIR = join(REPO_ROOT, 'packages');
const APPS_DIR = join(REPO_ROOT, 'apps');

/**
 * Roots scanned for the process.env rule but NOT for module-edge rules —
 * they contain no modules, but they are still code that must not read
 * configuration directly. Without these, the rule the README states
 * unconditionally would hold only inside packages/ and apps/.
 */
const EXTRA_SCAN_ROOTS = ['migrations', 'infrastructure', 'tests'] as const;

/**
 * FR-167 backstop: every HTTP route must be registered through `registerEndpoint`,
 * which derives it from a contract declaring all eight required dimensions.
 *
 * A direct `app.get(...)` bypasses the contract entirely — the route would exist
 * with no declared authentication, authorization, idempotency, rate limit or audit
 * behaviour, and nothing would notice.
 */
const ROUTE_METHOD_RE = /\b(?:app|server|fastify|instance)\s*\.\s*(get|post|put|patch|delete|route)\s*\(/g;
const API_SRC = 'apps/api/src';
/** contract.ts contains the sanctioned `app.route(...)` call that all routes flow through. */
const ROUTE_RULE_EXEMPT: readonly string[] = ['apps/api/src/contract.ts'];

/**
 * FR-228: nothing may delete a retained record.
 *
 * `deletable()` is the only sanctioned way to select expiry candidates — it
 * excludes anything still inside its window. A raw DELETE against the ledger or
 * its retention rows bypasses that entirely.
 *
 * `idempotency_key` is deliberately NOT covered: those records are non-evidentiary
 * (a stored response is a retry convenience, not audit evidence) and are swept at
 * 24 hours by design.
 */
const RETENTION_PROTECTED_TABLES = ['audit_event', 'record_retention'] as const;
const RETENTION_RULE_EXEMPT: readonly string[] = [
  'packages/audit/src/internal/retention.ts', // defines the guard
  'tests/integration/audit-ledger.test.ts', // clears fixtures as superuser, deliberately
];

/** AD-10 allowed write-dependency edges. Everything may import `shared`. */
const ALLOWED_EDGES: Readonly<Record<string, readonly string[]>> = {
  // apps
  // The HTTP surface composes the same framework-neutral wiki loop as MCP and
  // uses ingestion/knowledge/retrieval read helpers; it owns no domain tables.
  api: ['wiki', 'ingestion', 'identity', 'retrieval', 'knowledge', 'agent-platform', 'governance', 'billing'],
  // MCP is a thin stdio surface over the wiki loop plus read helpers. It owns
  // no data and reaches the database only through these modules. It imports
  // identity to authenticate agent credentials and enforce scopes per call.
  mcp: ['wiki', 'ingestion', 'knowledge', 'retrieval', 'identity'],
  web: [],
  // 'billing' added in Story 1.9. Metering must read EVERY tenant's rows to
  // attribute storage, which needs the BYPASSRLS credential — and AD-6 keeps
  // that credential unreachable from the API. So the privileged measurement can
  // only run in the worker, and this edge is a consequence of AD-6 rather than a
  // convenience. `billing` remains a leaf, so no cycle is introduced.
  worker: ['ingestion', 'identity', 'index', 'audit', 'notification', 'billing'],
  // packages
  // The wiki loop is an orchestrator: it owns no tables and composes ingestion,
  // synthesis, knowledge and retrieval. Every edge points downward into a
  // single-writer module, so no cycle is introduced.
  wiki: ['agent-platform', 'ingestion', 'knowledge', 'retrieval'],
  retrieval: ['audit'],
  knowledge: ['audit'],
  governance: ['knowledge', 'audit'],
  ingestion: ['knowledge'],
  index: ['audit'],
  'agent-platform': ['identity'],
  notification: ['identity'],
  identity: ['audit'],
  billing: [],
  audit: [], // the only true leaf
  shared: [],
};

/**
 * AD-5 — the tenant context must be set with a BOUND PARAMETER, never built into
 * SQL text.
 *
 * `withTenant` uses `set_config($1, $2, true)`, so the tenant id crosses as a
 * parameter and can never be parsed as SQL. The alternative — `SET LOCAL
 * app.tenant_id = '<id>'` — cannot take a parameter at all, because SET is not a
 * planned statement. Anyone reaching for it has to interpolate, and an
 * interpolated tenant id is a tenant-scoped SQL injection: the one value that
 * decides which tenant's data is visible, concatenated into the statement that
 * decides it.
 *
 * The code already does this correctly. Nothing asserted it, so the next author
 * to need a tenant context has no signal at all — which is how this class of
 * mistake arrives.
 */
const TENANT_SET_LOCAL_RE = /\bSET\s+(?:LOCAL\s+|SESSION\s+)?app\.tenant_id\b/i;
const TENANT_INTERPOLATION_RE = /set_config\s*\(\s*[^)]*(?:\$\{|'\s*\+|\+\s*')/;
const TENANT_RULE_EXEMPT: readonly string[] = [
  'infrastructure/ci/check-architecture.ts', // contains the detection patterns
  'tests/unit/architecture-check.test.ts', // plants the patterns as fixtures
];

/**
 * NFR-16 — no hardcoded credentials.
 *
 * Deliberately NARROW. A high-entropy-string detector on a codebase full of
 * UUIDs and SHA-256 digests produces false positives constantly, and a rule that
 * cries wolf gets an exemption list that eventually swallows the rule. These
 * patterns match assignment of a literal to a credential-shaped NAME, which is
 * the shape of the mistake rather than the shape of a secret.
 *
 * The dev-only Postgres passwords in compose and the test fixtures are NOT
 * matched, because they are not credentials — they grant access to a throwaway
 * local container. Pretending otherwise would train everyone to ignore this rule.
 */
const HARDCODED_SECRET_RE =
  /\b(?:password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|client[_-]?secret)\s*[:=]\s*['"`][^'"`$\n]{8,}['"`]/i;

/**
 * NFR-17/NFR-18 — every dynamic query site is parameterised.
 *
 * Matches a `query(...)` call whose SQL is assembled by template interpolation
 * or string concatenation. `$1` placeholders are the only sanctioned way to get
 * a value into a statement.
 *
 * Interpolating a static constant is still rejected. The rule cannot tell a
 * constant from a variable, and the version of this rule that tries becomes the
 * version that misses the one that mattered.
 */
const DYNAMIC_SQL_RE =
  /\.query\s*\(\s*`[^`]*\$\{|\.query\s*\(\s*['"][^'"]*['"]\s*\+|\.query\s*\(\s*[A-Za-z_$][\w$]*\s*\+\s*['"]/;

const SECURITY_RULE_EXEMPT: readonly string[] = [
  'infrastructure/ci/check-architecture.ts', // contains the detection patterns
  'tests/unit/architecture-check.test.ts', // plants them as fixtures
  'packages/shared/src/secrets.ts', // implements the redaction patterns
];

const UNIVERSAL = 'shared';
const CONFIG_FILE = 'packages/shared/src/config.ts';

/**
 * Files exempt from the process.env rule because they must contain the literal
 * string in order to enforce or test it. Kept deliberately to exactly two
 * entries — a broad exemption (e.g. all of tests/) would reopen the gap this
 * rule exists to close.
 */
const MIGRATIONS_DIR = join(REPO_ROOT, 'migrations');

const ENV_RULE_EXEMPT: readonly string[] = [
  'infrastructure/ci/check-architecture.ts', // contains the detection pattern
  'tests/unit/architecture-check.test.ts', // plants the pattern as test fixtures
];
// Matches value imports of a @wikern module. `import type` / `export type` are
// deliberately excluded: AD-10 governs WRITE-dependencies, and a type-only
// import erases at compile time, creating no runtime edge.
const IMPORT_RE = /(?<!\btype\s)(?:from|import)\s*\(?\s*['"]@wikern\/([a-z-]+)['"]/g;
const TYPE_ONLY_RE = /^\s*(?:import|export)\s+type\b/;

/**
 * AD-5 — every migration-created table must be tenant-scoped and RLS-protected.
 *
 * Parses `CREATE TABLE <name>` out of each migration and requires, somewhere in
 * the same migration set, all four of: a tenant_id column, ENABLE ROW LEVEL
 * SECURITY, FORCE ROW LEVEL SECURITY, and a CREATE POLICY. Omitting any one of
 * them leaves a table readable across tenants.
 */
async function checkMigrations(problems: Problem[]): Promise<number> {
  let sqlFiles: string[];
  try {
    sqlFiles = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();
  } catch {
    return 0;
  }

  let tableCount = 0;
  for (const file of sqlFiles) {
    const sql = await readFile(join(MIGRATIONS_DIR, file), 'utf8');
    // Strip line comments so a commented-out example never counts as real DDL.
    const code = sql.replace(/--[^\n]*/g, '');

    // Optional schema qualifier: `CREATE TABLE public.organizations` must yield
    // "organizations", not "public", or every downstream lookup searches for the
    // wrong identifier.
    for (const match of code.matchAll(
      /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:[a-z_][a-z0-9_]*\s*\.\s*)?([a-z_][a-z0-9_]*)/gi,
    )) {
      const table = match[1]!;
      // schema_migrations is the runner's own bookkeeping — not tenant data.
      if (table === 'schema_migrations') continue;
      tableCount += 1;

      const body = code.slice(match.index ?? 0);
      const createStmt = body.slice(0, body.indexOf(';') + 1);

      if (!/\btenant_id\b/i.test(createStmt)) {
        problems.push({ rule: 'AD-5', detail: `migrations/${file}: table "${table}" has no tenant_id column` });
      }
      const has = (re: RegExp): boolean => re.test(code);
      const qualified = `(?:[a-z_][a-z0-9_]*\\s*\\.\\s*)?${table}`;
      if (!has(new RegExp(`ALTER\\s+TABLE\\s+${qualified}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i'))) {
        problems.push({ rule: 'AD-5', detail: `migrations/${file}: table "${table}" never gets ENABLE ROW LEVEL SECURITY` });
      }
      if (!has(new RegExp(`ALTER\\s+TABLE\\s+${qualified}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY`, 'i'))) {
        problems.push({
          rule: 'AD-5',
          detail:
            `migrations/${file}: table "${table}" never gets FORCE ROW LEVEL SECURITY — ` +
            `without it the table owner (wikern_worker, which creates every table) bypasses the policy`,
        });
      }
      if (!has(new RegExp(`CREATE\\s+POLICY\\s+\\w+\\s+ON\\s+${qualified}\\b`, 'i'))) {
        problems.push({ rule: 'AD-5', detail: `migrations/${file}: table "${table}" has no RLS policy` });
      }
    }
  }
  return tableCount;
}

interface Problem {
  readonly rule: string;
  readonly detail: string;
}

async function tsFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      out.push(...(await tsFiles(full)));
    } else if (entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * Strip line and block comments before pattern-matching source.
 *
 * Without this, merely *mentioning* `process` + `.env` in a comment — including a
 * comment explaining the rule — trips the rule. Prose about a pattern is not a
 * use of it.
 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

async function moduleNames(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name);
  } catch {
    return [];
  }
}

/** Depth-first search for a cycle in the actual import graph. */
function findCycle(graph: Map<string, Set<string>>): string[] | undefined {
  const WHITE = 0;
  const GREY = 1;
  const BLACK = 2;
  const colour = new Map<string, number>();
  const stack: string[] = [];

  function visit(node: string): string[] | undefined {
    colour.set(node, GREY);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      const c = colour.get(next) ?? WHITE;
      if (c === GREY) return [...stack.slice(stack.indexOf(next)), next];
      if (c === WHITE) {
        const cycle = visit(next);
        if (cycle) return cycle;
      }
    }
    stack.pop();
    colour.set(node, BLACK);
    return undefined;
  }

  for (const node of graph.keys()) {
    if ((colour.get(node) ?? WHITE) === WHITE) {
      const cycle = visit(node);
      if (cycle) return cycle;
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  const problems: Problem[] = [];
  const packages = await moduleNames(PACKAGES_DIR);
  const apps = await moduleNames(APPS_DIR);
  const graph = new Map<string, Set<string>>();

  for (const [dir, modules] of [
    [PACKAGES_DIR, packages],
    [APPS_DIR, apps],
  ] as const) {
    for (const module of modules) {
      const edges = new Set<string>();
      const allowed = ALLOWED_EDGES[module];

      if (allowed === undefined) {
        problems.push({
          rule: 'AD-10',
          detail: `module "${module}" has no entry in ALLOWED_EDGES — add it deliberately, do not let it default`,
        });
      }

      for (const file of await tsFiles(join(dir, module, 'src'))) {
        const source = await readFile(file, 'utf8');
        const rel = relative(REPO_ROOT, file);

        // Rule 3 — process.env confined to the config module
        if (rel !== CONFIG_FILE && !ENV_RULE_EXEMPT.includes(rel) && /process\.env/.test(stripComments(source))) {
          problems.push({
            rule: 'NFR-34',
            detail: `${rel} reads process.env — configuration must be read only in ${CONFIG_FILE}`,
          });
        }

        // Rules 1 and 2 — collect edges. Skip type-only lines entirely.
        const valueSource = source
          .split('\n')
          .filter((line) => !TYPE_ONLY_RE.test(line))
          .join('\n');
        for (const match of valueSource.matchAll(IMPORT_RE)) {
          const target = match[1]!;
          if (target === UNIVERSAL || target === module) continue;
          edges.add(target);
          if (allowed !== undefined && !allowed.includes(target)) {
            problems.push({
              rule: 'AD-10',
              detail: `${rel} imports @wikern/${target} — "${module}" → "${target}" is not an allowed write-dependency edge`,
            });
          }
        }
      }
      graph.set(module, edges);
    }
  }

  // A cycle in the ACTUAL import graph is already impossible while every edge
  // is whitelisted, because the declared graph is acyclic — the edge rule above
  // rejects the disallowed edge a cycle would require. So the useful check is on
  // the DECLARATION: guard against a future edit to ALLOWED_EDGES introducing a
  // cycle into the permitted graph itself.
  const declared = new Map<string, Set<string>>(
    Object.entries(ALLOWED_EDGES).map(([k, v]) => [k, new Set(v)]),
  );
  const declaredCycle = findCycle(declared);
  if (declaredCycle) {
    problems.push({
      rule: 'AD-10',
      detail: `ALLOWED_EDGES itself contains a cycle: ${declaredCycle.join(' → ')} — the declared write-dependency graph must stay acyclic`,
    });
  }

  // Rule 4b — routes must be derived from a contract, not registered directly.
  for (const file of await tsFiles(join(REPO_ROOT, API_SRC))) {
    const rel = relative(REPO_ROOT, file);
    if (ROUTE_RULE_EXEMPT.includes(rel)) continue;
    const source = stripComments(await readFile(file, 'utf8'));
    for (const match of source.matchAll(ROUTE_METHOD_RE)) {
      problems.push({
        rule: 'FR-167',
        detail:
          `${rel} registers a route directly via .${match[1]}(...) — routes must go through ` +
          `registerEndpoint() so all eight FR-167 dimensions are declared. A direct registration ` +
          `has no contract and nothing would notice.`,
      });
    }
  }

  // Rule 4c — no raw DELETE against a retention-protected table.
  for (const root of ['apps', 'packages', 'infrastructure'] as const) {
    for (const file of await tsFiles(join(REPO_ROOT, root))) {
      const rel = relative(REPO_ROOT, file);
      if (RETENTION_RULE_EXEMPT.includes(rel)) continue;
      const source = stripComments(await readFile(file, 'utf8'));
      for (const table of RETENTION_PROTECTED_TABLES) {
        if (new RegExp(`DELETE\\s+FROM\\s+${table}\\b`, 'i').test(source)) {
          problems.push({
            rule: 'FR-228',
            detail:
              `${rel} deletes from "${table}" directly — retained records must be selected through ` +
              `deletable(), which excludes anything still inside its retention window. A raw DELETE ` +
              `can reach evidence the retention floor exists to protect.`,
          });
        }
      }
    }
  }

  // Rule 4d — the tenant context must be a bound parameter, never SQL text.
  for (const root of ['apps', 'packages', 'infrastructure', 'tests'] as const) {
    for (const file of await tsFiles(join(REPO_ROOT, root))) {
      const rel = relative(REPO_ROOT, file);
      if (TENANT_RULE_EXEMPT.includes(rel)) continue;
      const source = stripComments(await readFile(file, 'utf8'));

      if (TENANT_SET_LOCAL_RE.test(source)) {
        problems.push({
          rule: 'AD-5',
          detail:
            `${rel} sets app.tenant_id with a literal SET statement — SET cannot take a bound ` +
            `parameter, so the tenant id must be interpolated into SQL text. Use withTenant(), ` +
            `which calls set_config($1, $2, true). An interpolated tenant id is injection into the ` +
            `one value that decides which tenant's data is visible.`,
        });
      }

      if (TENANT_INTERPOLATION_RE.test(source)) {
        problems.push({
          rule: 'AD-5',
          detail:
            `${rel} builds a set_config(...) call by interpolation or concatenation — both ` +
            `arguments must be bound parameters.`,
        });
      }
    }
  }

  // Rule 4e — no hardcoded credentials, no string-built SQL.
  for (const root of ['apps', 'packages', 'infrastructure', 'tests'] as const) {
    for (const file of await tsFiles(join(REPO_ROOT, root))) {
      const rel = relative(REPO_ROOT, file);
      if (SECURITY_RULE_EXEMPT.includes(rel)) continue;
      const source = stripComments(await readFile(file, 'utf8'));

      if (HARDCODED_SECRET_RE.test(source)) {
        problems.push({
          rule: 'NFR-16',
          detail:
            `${rel} assigns a literal to a credential-shaped name — secrets must come from ` +
            `configuration or a secret file (readSecret), never from source. A credential in ` +
            `source is a credential in git history, which cannot be rotated away.`,
        });
      }

      if (DYNAMIC_SQL_RE.test(source)) {
        problems.push({
          rule: 'NFR-18',
          detail:
            `${rel} builds SQL by interpolation or concatenation — every value must cross as a ` +
            `bound parameter ($1). This is the same rule as AD-5's tenant context, applied to ` +
            `every other value.`,
        });
      }
    }
  }

  // Rule 3 also applies outside packages/ and apps/.
  for (const root of EXTRA_SCAN_ROOTS) {
    for (const file of await tsFiles(join(REPO_ROOT, root))) {
      const rel = relative(REPO_ROOT, file);
      if (rel === CONFIG_FILE || ENV_RULE_EXEMPT.includes(rel)) continue;
      const source = await readFile(file, 'utf8');
      if (/process\.env/.test(stripComments(source))) {
        problems.push({
          rule: 'NFR-34',
          detail: `${rel} reads process.env — configuration must be read only in ${CONFIG_FILE}`,
        });
      }
    }
  }

  const cycle = findCycle(graph);
  if (cycle) {
    problems.push({ rule: 'AD-10', detail: `import cycle detected: ${cycle.join(' → ')}` });
  }

  const tableCount = await checkMigrations(problems);

  if (problems.length > 0) {
    console.error('\n✗ Architecture check failed\n');
    for (const p of problems) console.error(`  [${p.rule}] ${p.detail}`);
    console.error(`\n${problems.length} problem(s).\n`);
    process.exitCode = 1;
    return;
  }

  console.log(
    `✓ Architecture check passed — ${graph.size} modules, ` +
      `no disallowed edges, no cycles, declared graph acyclic, ` +
      `process.env confined to the config module (scanned packages, apps, ${EXTRA_SCAN_ROOTS.join(', ')}), ` +
      `${tableCount} migration table(s) tenant-scoped with RLS enabled, forced and policied.`,
  );
}

await main();
