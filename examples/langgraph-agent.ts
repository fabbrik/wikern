/**
 * LangChain/LangGraph side of the cross-framework demo.
 *
 * Uses @langchain/mcp-adapters to discover the Wikern MCP tools as
 * DynamicStructuredTool instances, then orchestrates them with a compiled
 * LangGraph StateGraph.
 *
 *   --step write   ingest two sources and derive the linked wiki pages
 *   --step verify  read the discovery an ADK agent saved from a separate process
 *
 * The steps are deterministic and make no LLM calls; no model credentials are
 * required. The framework integration being demonstrated is LangChain's real
 * MCP adapter and LangGraph's graph runtime.
 */

import { MCPAdapter } from '@langchain/mcp-adapters';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  DISCOVERY_SLUG,
  INCIDENT_RUNBOOK_SLUG,
  LANGGRAPH_AGENT_ID,
  RELEASE_NOTES_SLUG,
  assertUuid,
  emitResult,
  loadDemoConfig,
  mcpServerSpec,
  parseCliArgs,
  parseTextJson,
} from './shared.ts';

interface LangChainMcpTool {
  readonly name: string;
  invoke(input: Record<string, unknown>): Promise<unknown>;
}

interface IngestResult {
  readonly created: boolean;
  readonly source: { readonly id: string; readonly title: string };
}

interface PageVersion {
  readonly slug: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly title: string;
  readonly body: string;
  readonly authorType: string;
  readonly authorId: string;
}

interface UpdateResult {
  readonly page: PageVersion;
  readonly created: boolean;
  readonly updated: boolean;
  readonly alreadyApplied: boolean;
  readonly links: ReadonlyArray<{ readonly toSlug: string; readonly relation: string }>;
  readonly unresolvedLinks: readonly string[];
}

interface ReadPageResult extends PageVersion {
  readonly sources: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly links: ReadonlyArray<{ readonly toSlug: string; readonly relation: string }>;
  readonly backlinks: ReadonlyArray<{ readonly fromSlug: string; readonly isCurrent: boolean }>;
}

function mapTools(tools: ReadonlyArray<{ readonly name: string }>): Map<string, LangChainMcpTool> {
  return new Map(tools.map((tool) => [tool.name, tool as unknown as LangChainMcpTool]));
}

async function callTool(
  tools: ReadonlyMap<string, LangChainMcpTool>,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const tool = tools.get(name);
  if (tool === undefined) throw new Error(`MCP tool not found: ${name}`);
  return tool.invoke(args);
}

const WriteState = Annotation.Root({
  releaseNotes: Annotation<Record<string, unknown>>({
    reducer: (_previous, next) => next,
    default: () => ({}),
  }),
  incidentRunbook: Annotation<Record<string, unknown>>({
    reducer: (_previous, next) => next,
    default: () => ({}),
  }),
  toolCalls: Annotation<string[]>({
    reducer: (previous, next) => [...previous, ...next],
    default: () => [],
  }),
});

const VerifyState = Annotation.Root({
  discovery: Annotation<Record<string, unknown>>({
    reducer: (_previous, next) => next,
    default: () => ({}),
  }),
  runbook: Annotation<Record<string, unknown>>({
    reducer: (_previous, next) => next,
    default: () => ({}),
  }),
  toolCalls: Annotation<string[]>({
    reducer: (previous, next) => [...previous, ...next],
    default: () => [],
  }),
});

async function runWrite(tools: ReadonlyMap<string, LangChainMcpTool>): Promise<Record<string, unknown>> {
  const graph = new StateGraph(WriteState)
    .addNode('create_release_notes', async () => {
      const ingested = parseTextJson<IngestResult>(
        await callTool(tools, 'ingest_source', {
          title: 'Release Train Notes',
          content: 'Releases ship every Tuesday. Rollbacks follow the rollback checklist in the runbook.',
          uri: 'demo://release-train-notes',
        }),
      );
      const derived = parseTextJson<UpdateResult>(
        await callTool(tools, 'update_wiki', { sourceId: ingested.source.id }),
      );
      if (derived.page.slug !== RELEASE_NOTES_SLUG) {
        throw new Error(`unexpected slug for release notes: ${derived.page.slug}`);
      }
      return {
        releaseNotes: {
          sourceId: ingested.source.id,
          slug: derived.page.slug,
          versionId: derived.page.versionId,
          versionNumber: derived.page.versionNumber,
        },
        toolCalls: ['ingest_source', 'update_wiki'],
      };
    })
    .addNode('create_incident_runbook', async () => {
      const ingested = parseTextJson<IngestResult>(
        await callTool(tools, 'ingest_source', {
          title: 'Checkout Incident Runbook',
          content:
            'When checkout latency crosses two seconds, roll back the previous release first. ' +
            'Track the release cadence in [[release-train-notes]]. After rollback, confirm p95 latency is below 300ms.',
          uri: 'demo://checkout-incident-runbook',
        }),
      );
      const derived = parseTextJson<UpdateResult>(
        await callTool(tools, 'update_wiki', { sourceId: ingested.source.id }),
      );
      if (derived.page.slug !== INCIDENT_RUNBOOK_SLUG) {
        throw new Error(`unexpected slug for incident runbook: ${derived.page.slug}`);
      }
      return {
        incidentRunbook: {
          sourceId: ingested.source.id,
          slug: derived.page.slug,
          versionId: derived.page.versionId,
          versionNumber: derived.page.versionNumber,
          links: derived.links,
          unresolvedLinks: derived.unresolvedLinks,
        },
        toolCalls: ['ingest_source', 'update_wiki'],
      };
    })
    .addEdge(START, 'create_release_notes')
    .addEdge('create_release_notes', 'create_incident_runbook')
    .addEdge('create_incident_runbook', END);

  const compiled = graph.compile();
  const finalState = await compiled.invoke({});
  return {
    framework: 'langgraph',
    step: 'write',
    releaseNotes: finalState.releaseNotes,
    incidentRunbook: finalState.incidentRunbook,
    toolCalls: finalState.toolCalls,
  };
}

async function runVerify(tools: ReadonlyMap<string, LangChainMcpTool>): Promise<Record<string, unknown>> {
  const graph = new StateGraph(VerifyState)
    .addNode('read_discovery', async () => {
      const page = parseTextJson<ReadPageResult>(
        await callTool(tools, 'read_page', { slug: DISCOVERY_SLUG }),
      );
      return {
        discovery: {
          slug: page.slug,
          versionId: page.versionId,
          versionNumber: page.versionNumber,
          title: page.title,
          body: page.body,
          authorType: page.authorType,
          authorId: page.authorId,
        },
        toolCalls: ['read_page'],
      };
    })
    .addNode('read_runbook', async () => {
      const page = parseTextJson<ReadPageResult>(
        await callTool(tools, 'read_page', { slug: INCIDENT_RUNBOOK_SLUG }),
      );
      return {
        runbook: {
          slug: page.slug,
          versionId: page.versionId,
          versionNumber: page.versionNumber,
          sources: page.sources,
          links: page.links,
          backlinks: page.backlinks,
        },
        toolCalls: ['read_page'],
      };
    })
    .addEdge(START, 'read_discovery')
    .addEdge('read_discovery', 'read_runbook')
    .addEdge('read_runbook', END);

  const compiled = graph.compile();
  const finalState = await compiled.invoke({});
  return {
    framework: 'langgraph',
    step: 'verify',
    discovery: finalState.discovery,
    runbook: finalState.runbook,
    toolCalls: finalState.toolCalls,
  };
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const tenantId = assertUuid('tenant', args['tenant']);
  const agentId =
    args['agent-id'] === undefined ? LANGGRAPH_AGENT_ID : assertUuid('agent-id', args['agent-id']);
  const step = args['step'] ?? 'write';
  if (step !== 'write' && step !== 'verify') {
    throw new Error('--step must be either "write" or "verify"');
  }

  const config = loadDemoConfig();
  const server = mcpServerSpec(config, tenantId, agentId);
  const adapter = new MCPAdapter({
    // Expose the MCP tool names unchanged so both frameworks call the same names.
    prefixToolNameWithServerName: false,
    servers: {
      wikern: {
        transport: 'stdio',
        command: server.command,
        args: [...server.args],
        env: server.env,
        cwd: server.cwd,
      },
    },
  });

  try {
    const tools = mapTools(await adapter.listTools());
    const result = step === 'write' ? await runWrite(tools) : await runVerify(tools);
    emitResult(result);
  } finally {
    await adapter.close();
  }
}

try {
  await main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
