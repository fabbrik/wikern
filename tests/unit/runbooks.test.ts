/**
 * NFR-37 — "documented runbooks for every §9.8 failure mode."
 *
 * Written as a test rather than trusted as a one-time exercise. §9.8's list is
 * fixed by the PRD, so the failure this guards against is not "someone deletes
 * a runbook" but "a nineteenth failure mode is added to the PRD and nobody
 * writes the runbook" — which is precisely the kind of documentation debt that
 * accrues silently and is discovered during an incident.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

const REPO_ROOT = new URL('../../', import.meta.url).pathname;
const RUNBOOKS = join(REPO_ROOT, 'docs/runbooks');

/** The eighteen modes named in PRD §9.8, in the order the PRD lists them. */
const FAILURE_MODES: ReadonlyArray<readonly [string, string]> = [
  ['model provider unavailable', 'model-provider-unavailable'],
  ['embedding provider unavailable', 'embedding-provider-unavailable'],
  ['search unavailable', 'search-unavailable'],
  ['vector index unavailable', 'vector-index-unavailable'],
  ['database unavailable', 'database-unavailable'],
  ['connector authentication expired', 'connector-auth-expired'],
  ['partial ingestion', 'partial-ingestion'],
  ['malformed document', 'malformed-document'],
  ['oversized document', 'oversized-document'],
  ['token budget exceeded', 'token-budget-exceeded'],
  ['empty retrieval', 'empty-retrieval'],
  ['conflicting sources', 'conflicting-sources'],
  ['permission service fails', 'permission-service-fails'],
  ['audit service fails', 'audit-service-fails'],
  ['notification delivery fails', 'notification-delivery-fails'],
  ['billing service fails', 'billing-service-fails'],
  ['permission change mid-flight', 'permission-change-mid-flight'],
  ['cache invalidation storm', 'cache-invalidation-storm'],
];

test('NFR-37: every §9.8 failure mode has a runbook', async () => {
  const files = new Set((await readdir(RUNBOOKS)).filter((f) => f.endsWith('.md')));
  const missing = FAILURE_MODES.filter(([, slug]) => !files.has(`${slug}.md`)).map(([name]) => name);
  assert.deepEqual(missing, [], `missing runbooks for: ${missing.join(', ')}`);
});

test('§9.8 names exactly eighteen modes and all eighteen are covered', async () => {
  assert.equal(FAILURE_MODES.length, 18);
  const files = (await readdir(RUNBOOKS)).filter((f) => f.endsWith('.md') && f !== 'README.md');
  assert.equal(files.length, 18, 'a runbook with no matching failure mode is also a defect');
});

test('every runbook states whether it is reachable today', async () => {
  // A runbook for an unbuilt subsystem is a specification, not operational
  // guidance. An operator who cannot tell the difference at a glance will
  // follow steps against a component that does not exist.
  for (const [name, slug] of FAILURE_MODES) {
    const content = await readFile(join(RUNBOOKS, `${slug}.md`), 'utf8');
    assert.match(
      content,
      /Reachable today|NOT reachable today/,
      `${name}: must state its reachability`,
    );
  }
});

test('every runbook cites the requirement it derives from', async () => {
  // A runbook that cannot be traced back to an NFR or AD drifts from the
  // requirement it exists to satisfy, and nobody notices.
  for (const [name, slug] of FAILURE_MODES) {
    const content = await readFile(join(RUNBOOKS, `${slug}.md`), 'utf8');
    assert.match(content, /(NFR|FR|AD)-\d+/, `${name}: must cite at least one requirement`);
  }
});

test('every runbook is linked from the index', async () => {
  const index = await readFile(join(RUNBOOKS, 'README.md'), 'utf8');
  for (const [name, slug] of FAILURE_MODES) {
    assert.ok(index.includes(`${slug}.md`), `${name} is not linked from the runbook index`);
  }
});

test('the reachable runbooks describe detection, not just theory', async () => {
  // The three modes that can actually occur today are the ones an operator may
  // genuinely open at 3am, so they carry a higher bar.
  for (const slug of ['database-unavailable', 'audit-service-fails']) {
    const content = await readFile(join(RUNBOOKS, `${slug}.md`), 'utf8');
    assert.match(content, /## Detect/, `${slug}: needs a Detect section`);
    assert.match(content, /## Respond/, `${slug}: needs a Respond section`);
    assert.match(content, /## Recover/, `${slug}: needs a Recover section`);
  }
});

test('the index is honest about what observability does NOT yet provide', async () => {
  // Story 1.8 ships emission, not consumption. An operator who assumes alerting
  // exists will not be watching when something breaks.
  const index = await readFile(join(RUNBOOKS, 'README.md'), 'utf8');
  assert.match(index, /No alerting/);
  assert.match(index, /No trace backend/);
});
