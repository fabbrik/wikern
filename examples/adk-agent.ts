/**
 * Google ADK side of the cross-framework demo.
 *
 * Uses ADK's McpToolset over stdio to discover the Wikern tools and invokes
 * them as ADK BaseTool instances with a real ADK Context. It queries the wiki
 * page a LangGraph agent wrote in another process, pins the citation by
 * version id, saves a discovery page, and verifies the retrieval receipt.
 *
 * The sequence is deterministic and makes no LLM calls; no model credentials
 * are required. The framework integration being demonstrated is ADK's real
 * McpToolset/McpTool client.
 */

import {
  Context,
  InvocationContext,
  McpToolset,
  PluginManager,
  createSession,
} from '@google/adk';
import {
  ADK_AGENT_ID,
  DISCOVERY_SLUG,
  INCIDENT_QUERY,
  INCIDENT_RUNBOOK_SLUG,
  assertUuid,
  emitResult,
  loadDemoConfig,
  mcpServerSpec,
  parseCliArgs,
  parseMcpResult,
} from './shared.ts';

interface QueryCitation {
  readonly index: number;
  readonly slug: string;
  readonly title: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly snippet: string | null;
  readonly body: string;
}

interface QueryResult {
  readonly query: string;
  readonly mode: string;
  readonly degradedReason: string | null;
  readonly receiptId: string | null;
  readonly citations: readonly QueryCitation[];
}

interface VersionResult {
  readonly slug: string;
  readonly versionId: string;
  readonly versionNumber: number;
  readonly title: string;
  readonly body: string;
}

interface SaveResult {
  readonly created: boolean;
  readonly updated: boolean;
  readonly page: {
    readonly slug: string;
    readonly versionId: string;
    readonly versionNumber: number;
    readonly title: string;
    readonly body: string;
  };
}

interface ReceiptResult {
  readonly id: string;
  readonly query: string;
  readonly mode: string;
  readonly hits: ReadonlyArray<{
    readonly rank: number;
    readonly versionId: string;
    readonly slug: string;
    readonly versionNumber: number;
  }>;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const tenantId = assertUuid('tenant', args['tenant']);
  const agentId = args['agent-id'] === undefined ? ADK_AGENT_ID : assertUuid('agent-id', args['agent-id']);
  const query = args['query'] ?? INCIDENT_QUERY;
  const expectedSlug = args['expect-slug'] ?? INCIDENT_RUNBOOK_SLUG;
  const discoverySlug = args['save-slug'] ?? DISCOVERY_SLUG;

  const config = loadDemoConfig();
  const server = mcpServerSpec(config, tenantId, agentId);
  const toolset = new McpToolset({
    connectionParams: {
      type: 'StdioConnectionParams',
      serverParams: {
        command: server.command,
        args: [...server.args],
        env: server.env,
        cwd: server.cwd,
        stderr: 'pipe',
      },
    },
  });

  try {
    const discovered = await toolset.getTools();
    const tools = new Map(discovered.map((tool) => [tool.name, tool]));

    const session = createSession({
      id: `adk-session-${tenantId}`,
      appName: 'wikern-adk-demo',
      userId: 'adk-demo-user',
    });
    const invocationContext = new InvocationContext({
      invocationId: `adk-invocation-${Date.now()}`,
      session,
      pluginManager: new PluginManager(),
    });
    const toolContext = new Context({ invocationContext });

    const callTool = async <T>(name: string, toolArgs: Record<string, unknown>): Promise<T> => {
      const tool = tools.get(name);
      if (tool === undefined) throw new Error(`MCP tool not found: ${name}`);
      const result = await tool.runAsync({ args: toolArgs, toolContext });
      return parseMcpResult<T>(result);
    };

    const queried = await callTool<QueryResult>('query_wiki', { query, limit: 5 });
    const citation = queried.citations.find((entry) => entry.slug === expectedSlug);
    if (citation === undefined) {
      throw new Error(
        `query did not return ${expectedSlug}; got ${queried.citations.map((c) => c.slug).join(', ') || 'nothing'}`,
      );
    }

    const pinned = await callTool<VersionResult>('read_version', { versionId: citation.versionId });
    if (pinned.versionNumber !== citation.versionNumber) {
      throw new Error('read_version returned a different version number than the citation');
    }

    const discoveryBody = [
      '# Incident Follow-up',
      '',
      `Saved by the Google ADK agent from citation [${citation.index}] of \`${citation.slug}\` (version ${citation.versionNumber}).`,
      '',
      '## Evidence',
      '',
      `> ${citation.body.split('\n').find((line) => line.trim() !== '') ?? citation.title}`,
      '',
      '## Recommended action',
      '',
      'Rehearse the rollback before the next release train and confirm p95 latency recovers.',
      '',
      `See [[${citation.slug}]] for the full runbook.`,
      '',
    ].join('\n');

    const saved = await callTool<SaveResult>('save_discovery', {
      slug: discoverySlug,
      title: 'Incident Follow-up',
      body: discoveryBody,
    });

    if (queried.receiptId === null) throw new Error('query_wiki returned no receiptId');
    const receipt = await callTool<ReceiptResult>('read_receipt', { receiptId: queried.receiptId });
    const pinnedInReceipt = receipt.hits.some((hit) => hit.versionId === citation.versionId);
    if (!pinnedInReceipt) throw new Error('receipt does not contain the cited version');

    emitResult({
      framework: 'google-adk',
      toolsDiscovered: [...tools.keys()].sort(),
      query: {
        query: queried.query,
        mode: queried.mode,
        degradedReason: queried.degradedReason,
        receiptId: queried.receiptId,
      },
      citation: {
        index: citation.index,
        slug: citation.slug,
        title: citation.title,
        versionId: citation.versionId,
        versionNumber: citation.versionNumber,
        bodyMatchesPinnedVersion: pinned.body === citation.body,
      },
      receipt: {
        id: receipt.id,
        hitCount: receipt.hits.length,
        pinnedVersionPresent: pinnedInReceipt,
      },
      discovery: {
        slug: saved.page.slug,
        versionId: saved.page.versionId,
        versionNumber: saved.page.versionNumber,
        created: saved.created,
        body: saved.page.body,
      },
    });
  } finally {
    await toolset.close();
  }
}

try {
  await main();
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
