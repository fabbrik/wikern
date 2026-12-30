/**
 * Two-framework demo over one Wikern wiki.
 *
 *   1. A LangGraph agent (LangChain MCP adapter) ingests two sources and
 *      derives linked wiki pages.
 *   2. A Google ADK agent (McpToolset) queries the wiki, pins and verifies the
 *      cited version, and saves a discovery page.
 *   3. A new LangGraph agent process reads that discovery and the linked
 *      runbook, proving the state persisted across frameworks and processes.
 *
 * Each step runs in its own OS process and launches its own `apps/mcp` stdio
 * server against the same tenant. No LLM credentials are required.
 *
 * Usage: pnpm --filter @wikern/examples demo [-- --tenant <uuid>]
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ADK_AGENT_ID,
  DISCOVERY_SLUG,
  INCIDENT_RUNBOOK_SLUG,
  LANGGRAPH_AGENT_ID,
  RELEASE_NOTES_SLUG,
  assertUuid,
  extractResult,
  newTenantId,
  parseCliArgs,
  seedTenant,
} from './shared.ts';

const EXAMPLES_DIR = dirname(fileURLToPath(import.meta.url));

interface ProcessOutput {
  readonly stdout: string;
  readonly stderr: string;
}

function runAgent(script: string, args: readonly string[]): Promise<ProcessOutput> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(EXAMPLES_DIR, script), ...args], {
      cwd: join(EXAMPLES_DIR, '..'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else {
        reject(
          new Error(
            `${script} exited with code ${String(code)}\nstdout:\n${stdout}\nstderr:\n${stderr}`,
          ),
        );
      }
    });
  });
}

function expectEqual<T>(actual: T, expected: T, label: string): void {
  if (actual !== expected) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function expectTrue(value: boolean, label: string): void {
  if (!value) throw new Error(label);
}

interface WriterResult {
  readonly framework: string;
  readonly step: string;
  readonly releaseNotes: { readonly slug: string; readonly versionId: string; readonly sourceId: string };
  readonly incidentRunbook: {
    readonly slug: string;
    readonly versionId: string;
    readonly sourceId: string;
    readonly links: ReadonlyArray<{ readonly toSlug: string }>;
    readonly unresolvedLinks: readonly string[];
  };
}

interface AdkResult {
  readonly framework: string;
  readonly toolsDiscovered: readonly string[];
  readonly query: { readonly mode: string; readonly receiptId: string };
  readonly citation: {
    readonly slug: string;
    readonly versionId: string;
    readonly versionNumber: number;
    readonly bodyMatchesPinnedVersion: boolean;
  };
  readonly receipt: { readonly id: string; readonly pinnedVersionPresent: boolean };
  readonly discovery: {
    readonly slug: string;
    readonly versionId: string;
    readonly created: boolean;
    readonly body: string;
  };
}

interface VerifierResult {
  readonly framework: string;
  readonly step: string;
  readonly discovery: {
    readonly slug: string;
    readonly versionId: string;
    readonly authorId: string;
    readonly body: string;
  };
  readonly runbook: {
    readonly slug: string;
    readonly sources: ReadonlyArray<{ readonly id: string }>;
    readonly links: ReadonlyArray<{ readonly toSlug: string }>;
  };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const tenantId =
    args['tenant'] === undefined ? newTenantId() : assertUuid('tenant', args['tenant']);
  await seedTenant(tenantId);

  console.log(`[demo] tenant ${tenantId}`);

  // Step 1 — LangGraph/LangChain writer.
  console.log('[demo] 1/3 LangGraph agent ingests sources and derives wiki pages...');
  const writerRun = await runAgent('langgraph-agent.ts', [
    '--tenant',
    tenantId,
    '--agent-id',
    LANGGRAPH_AGENT_ID,
    '--step',
    'write',
  ]);
  const writer = extractResult(writerRun.stdout) as WriterResult;
  expectEqual(writer.framework, 'langgraph', 'writer framework');
  expectEqual(writer.step, 'write', 'writer step');
  expectEqual(writer.releaseNotes.slug, RELEASE_NOTES_SLUG, 'release notes slug');
  expectEqual(writer.incidentRunbook.slug, INCIDENT_RUNBOOK_SLUG, 'incident runbook slug');
  expectTrue(
    writer.incidentRunbook.links.some((link) => link.toSlug === RELEASE_NOTES_SLUG),
    'the derived runbook must link to the release notes page',
  );
  expectEqual(writer.incidentRunbook.unresolvedLinks.length, 0, 'unresolved links');

  // Step 2 — Google ADK researcher.
  console.log('[demo] 2/3 Google ADK agent queries, cites and saves a discovery...');
  const adkRun = await runAgent('adk-agent.ts', [
    '--tenant',
    tenantId,
    '--agent-id',
    ADK_AGENT_ID,
    '--expect-slug',
    INCIDENT_RUNBOOK_SLUG,
    '--save-slug',
    DISCOVERY_SLUG,
  ]);
  const adk = extractResult(adkRun.stdout) as AdkResult;
  expectEqual(adk.framework, 'google-adk', 'ADK framework');
  expectTrue(adk.toolsDiscovered.includes('query_wiki'), 'ADK must discover query_wiki');
  expectTrue(adk.toolsDiscovered.includes('save_discovery'), 'ADK must discover save_discovery');
  expectEqual(adk.query.mode, 'lexical', 'query mode without an embedder');
  expectEqual(adk.citation.slug, INCIDENT_RUNBOOK_SLUG, 'cited slug');
  expectEqual(
    adk.citation.versionId,
    writer.incidentRunbook.versionId,
    'the citation must point at the version LangGraph created',
  );
  expectTrue(adk.citation.bodyMatchesPinnedVersion, 'read_version must match the citation body');
  expectTrue(adk.receipt.pinnedVersionPresent, 'the receipt must contain the cited version');
  expectTrue(adk.discovery.created, 'the discovery must be a newly created page');
  expectEqual(adk.discovery.slug, DISCOVERY_SLUG, 'discovery slug');

  // Step 3 — a fresh LangGraph process reads what the ADK process wrote.
  console.log('[demo] 3/3 a fresh LangGraph agent process verifies shared state...');
  const verifyRun = await runAgent('langgraph-agent.ts', [
    '--tenant',
    tenantId,
    '--agent-id',
    LANGGRAPH_AGENT_ID,
    '--step',
    'verify',
  ]);
  const verifier = extractResult(verifyRun.stdout) as VerifierResult;
  expectEqual(verifier.framework, 'langgraph', 'verifier framework');
  expectEqual(verifier.step, 'verify', 'verifier step');
  expectEqual(verifier.discovery.slug, DISCOVERY_SLUG, 'read discovery slug');
  expectEqual(
    verifier.discovery.versionId,
    adk.discovery.versionId,
    'the verifier must see the exact version ADK saved',
  );
  expectEqual(verifier.discovery.authorId, ADK_AGENT_ID, 'discovery page author');
  expectTrue(
    verifier.discovery.body.includes('Google ADK agent'),
    'the discovery body written by ADK must be visible to LangGraph',
  );
  expectEqual(verifier.runbook.slug, INCIDENT_RUNBOOK_SLUG, 'read runbook slug');
  expectTrue(
    verifier.runbook.sources.some((source) => source.id === writer.incidentRunbook.sourceId),
    'the runbook provenance must point at the source ingested by LangGraph',
  );
  expectTrue(
    verifier.runbook.links.some((link) => link.toSlug === RELEASE_NOTES_SLUG),
    'the runbook link graph must survive across processes',
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        tenantId,
        flow: [
          'LangGraph ingest_source + update_wiki -> checkout-incident-runbook links release-train-notes',
          'Google ADK query_wiki -> cited version -> save_discovery -> read_receipt',
          'LangGraph read_page -> sees ADK discovery and original provenance',
        ],
        citedVersion: {
          slug: adk.citation.slug,
          versionId: adk.citation.versionId,
          versionNumber: adk.citation.versionNumber,
          receiptId: adk.query.receiptId,
          mode: adk.query.mode,
        },
        savedDiscovery: {
          slug: adk.discovery.slug,
          versionId: adk.discovery.versionId,
          readByOtherAgent: verifier.discovery.authorId === ADK_AGENT_ID,
        },
      },
      null,
      2,
    ),
  );
}

try {
  await main();
} catch (error) {
  console.error(`[demo] FAILED: ${(error as Error).message}`);
  process.exitCode = 1;
}
