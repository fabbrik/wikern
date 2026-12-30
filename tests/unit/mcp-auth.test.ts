/**
 * ADR 0002 / STORY-0007 — MCP credential auth and tool scope mapping (no DB).
 *
 * Integration coverage in `tests/integration/mcp-auth.test.ts` drives the real
 * stdio server against Postgres; these tests pin the pure mapping, the
 * fail-closed scope check, startup refusal rules, and per-call re-authentication
 * wiring without needing infrastructure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TOOL_ACTIONS,
  ToolForbiddenError,
  ToolUnauthenticatedError,
  actionForTool,
  createAuthorizedOperations,
  createToolAuthorizer,
  isToolAllowed,
  resolveMcpAuth,
  McpAuthStartupError,
} from '../../apps/mcp/src/auth.ts';
import { TOOL_DEFINITIONS, type WikiOperations } from '../../apps/mcp/src/tools.ts';
import { formatCredentialToken, hashCredentialSecret } from '../../packages/identity/src/index.ts';
import type { PoolLike } from '../../packages/shared/src/index.ts';

const TENANT = '018f3a1c-0000-7000-8000-0000000017aa';
const AGENT = '018f3a1c-0000-7000-8000-00000000a017';
const CREDENTIAL = '018f3a1c-0000-7000-8000-00000000c017';
const SECRET = 'B'.repeat(43);
const TOKEN = formatCredentialToken(TENANT, SECRET);

test('every MCP tool maps to the same action vocabulary as the HTTP contracts', () => {
  const toolNames = TOOL_DEFINITIONS.map((tool) => tool.name).sort();
  assert.deepEqual(Object.keys(TOOL_ACTIONS).sort(), toolNames);
  assert.deepEqual(TOOL_ACTIONS, {
    ingest_source: 'wiki.source.ingest',
    update_wiki: 'wiki.source.apply',
    query_wiki: 'wiki.query',
    save_discovery: 'wiki.discovery.save',
    list_pages: 'wiki.page.list',
    read_page: 'wiki.page.read',
    read_version: 'wiki.version.read',
    list_sources: 'wiki.source.list',
    read_receipt: 'wiki.receipt.read',
  });
  assert.equal(actionForTool('read_page'), 'wiki.page.read');
  assert.equal(actionForTool('drop_tables'), undefined);
});

test('scope matching allows exact, namespace-wildcard and global scopes and fails closed', () => {
  assert.equal(isToolAllowed(['wiki.page.read'], 'read_page'), true);
  assert.equal(isToolAllowed(['wiki.*'], 'ingest_source'), true);
  assert.equal(isToolAllowed(['*'], 'read_receipt'), true);
  assert.equal(isToolAllowed([], 'read_page'), false);
  assert.equal(isToolAllowed(['wiki.page.list'], 'read_page'), false);
  assert.equal(isToolAllowed(['wiki'], 'read_page'), false);
  assert.equal(isToolAllowed(['*'], 'not_a_tool'), false);
});

interface StubClient {
  query(sql: string, values?: readonly unknown[]): Promise<unknown>;
}

function stubPool(options: { scopes?: readonly string[]; revokedAt?: Date | null } = {}): PoolLike & {
  readonly queries: Array<{ sql: string; values: readonly unknown[] | undefined }>;
} {
  const queries: Array<{ sql: string; values: readonly unknown[] | undefined }> = [];
  const row =
    options.scopes === undefined
      ? undefined
      : {
          id: CREDENTIAL,
          tenant_id: TENANT,
          agent_id: AGENT,
          scopes: options.scopes,
          expires_at: null,
          revoked_at: options.revokedAt ?? null,
        };
  const client: StubClient = {
    async query(sql, values) {
      queries.push({ sql, values });
      if (sql.includes('FROM agent_credential')) {
        return { rows: row === undefined ? [] : [row] };
      }
      if (sql.includes('FROM agent WHERE id')) {
        return { rows: row === undefined ? [] : [{ id: AGENT }] };
      }
      return { rows: [] };
    },
  };
  const pool: PoolLike = {
    idleCount: 0,
    totalCount: 1,
    async connect() {
      return {
        query: client.query.bind(client),
        release() {},
      };
    },
  };
  return Object.assign(pool, { queries });
}

test('per-call authorizer re-authenticates and enforces scopes; revocation denies the call', async () => {
  const pool = stubPool({ scopes: ['wiki.page.read'] });
  const auth = await resolveMcpAuth({
    pool,
    agentToken: TOKEN,
    allowHeaderTenant: false,
    tenantId: undefined,
    agentId: undefined,
  });
  assert.equal(auth.mode, 'credential');
  assert.equal(auth.tenantId, TENANT);
  assert.equal(auth.agentId, AGENT);
  assert.equal(auth.credentialId, CREDENTIAL);
  assert.deepEqual(auth.scopes, ['wiki.page.read']);
  assert.equal(auth.authorizationEpoch, 0);

  const authorize = createToolAuthorizer(pool, auth);
  await authorize('read_page');

  await assert.rejects(
    () => authorize('ingest_source'),
    (error: unknown) => {
      assert.ok(error instanceof ToolForbiddenError);
      assert.equal(error.code, 'forbidden');
      assert.equal(error.action, 'wiki.source.ingest');
      return true;
    },
  );

  const revokedPool = stubPool({ scopes: ['*'], revokedAt: new Date() });
  const revokedAuth = await resolveMcpAuth({
    pool: revokedPool,
    agentToken: TOKEN,
    allowHeaderTenant: false,
    tenantId: undefined,
    agentId: undefined,
  }).catch((error: unknown) => error);
  assert.ok(revokedAuth instanceof McpAuthStartupError, 'revoked credential refuses startup');

  // A credential that is valid at startup and revoked later is re-checked per call.
  let revoked = false;
  const dynamicPool: PoolLike = {
    idleCount: 0,
    totalCount: 1,
    async connect() {
      return {
        async query(sql) {
          if (sql.includes('FROM agent_credential')) {
            return {
              rows: [
                {
                  id: CREDENTIAL,
                  tenant_id: TENANT,
                  agent_id: AGENT,
                  scopes: ['*'],
                  expires_at: null,
                  revoked_at: revoked ? new Date() : null,
                },
              ],
            };
          }
          if (sql.includes('FROM agent WHERE id')) {
            return { rows: [{ id: AGENT }] };
          }
          return { rows: [] };
        },
        release() {},
      };
    },
  };
  const dynamicAuth = await resolveMcpAuth({
    pool: dynamicPool,
    agentToken: TOKEN,
    allowHeaderTenant: false,
    tenantId: undefined,
    agentId: undefined,
  });
  const dynamicAuthorize = createToolAuthorizer(dynamicPool, dynamicAuth);
  await dynamicAuthorize('list_pages');
  revoked = true;
  await assert.rejects(
    () => dynamicAuthorize('list_pages'),
    (error: unknown) => {
      assert.ok(error instanceof ToolUnauthenticatedError);
      assert.equal(error.code, 'unauthenticated');
      return true;
    },
  );

  // The token hash is checked, never the plaintext token.
  const authLookups = pool.queries.filter((q) => q.sql.includes('FROM agent_credential'));
  assert.ok(authLookups.length >= 2, 'startup and per-call both query the credential');
  for (const lookup of authLookups) {
    assert.ok(lookup.values?.includes(hashCredentialSecret(SECRET)));
    assert.ok(!lookup.values?.includes(TOKEN));
  }
});

test('startup refuses missing, malformed, or conflicting credential configuration', async () => {
  const pool = stubPool();

  await assert.rejects(
    () =>
      resolveMcpAuth({
        pool,
        agentToken: 'not-a-token',
        allowHeaderTenant: false,
        tenantId: undefined,
        agentId: undefined,
      }),
    (error: unknown) => error instanceof McpAuthStartupError && /malformed/.test(error.message),
  );

  await assert.rejects(
    () =>
      resolveMcpAuth({
        pool,
        agentToken: TOKEN,
        allowHeaderTenant: true,
        tenantId: TENANT,
        agentId: undefined,
      }),
    (error: unknown) => error instanceof McpAuthStartupError && /cannot be combined/.test(error.message),
  );

  await assert.rejects(
    () =>
      resolveMcpAuth({
        pool,
        agentToken: undefined,
        allowHeaderTenant: false,
        tenantId: TENANT,
        agentId: undefined,
      }),
    (error: unknown) => error instanceof McpAuthStartupError && /WIKERN_AGENT_TOKEN is required/.test(error.message),
  );

  await assert.rejects(
    () =>
      resolveMcpAuth({
        pool,
        agentToken: undefined,
        allowHeaderTenant: true,
        tenantId: undefined,
        agentId: undefined,
      }),
    (error: unknown) => error instanceof McpAuthStartupError && /--tenant is required/.test(error.message),
  );

  const dev = await resolveMcpAuth({
    pool,
    agentToken: undefined,
    allowHeaderTenant: true,
    tenantId: TENANT,
    agentId: AGENT,
  });
  assert.deepEqual(dev, { mode: 'dev-header', tenantId: TENANT, agentId: AGENT });

  // The gated dev stand-in does not touch the credential table.
  const devPool = stubPool();
  const devAuthorize = createToolAuthorizer(devPool, dev);
  await devAuthorize('ingest_source');
  assert.equal(devPool.queries.length, 0);
});

test('authorized operations route every method through the authorizer before the base call', async () => {
  const calls: string[] = [];
  const base: WikiOperations = {
    ingestSource: async () => {
      calls.push('ingestSource');
      return {};
    },
    updateWiki: async () => {
      calls.push('updateWiki');
      return {};
    },
    queryWiki: async () => {
      calls.push('queryWiki');
      return {};
    },
    readPage: async () => {
      calls.push('readPage');
      return {};
    },
    readVersion: async () => {
      calls.push('readVersion');
      return {};
    },
    saveDiscovery: async () => {
      calls.push('saveDiscovery');
      return {};
    },
    listPages: async () => {
      calls.push('listPages');
      return {};
    },
    listSources: async () => {
      calls.push('listSources');
      return {};
    },
    readReceipt: async () => {
      calls.push('readReceipt');
      return {};
    },
  };
  const authorized: string[] = [];
  const ops = createAuthorizedOperations(base, async (toolName) => {
    authorized.push(toolName);
  });

  await ops.ingestSource({ title: 't', content: 'c' });
  await ops.updateWiki({ sourceId: AGENT });
  await ops.queryWiki({ query: 'q' });
  await ops.readPage({ slug: 's' });
  await ops.readVersion({ versionId: AGENT });
  await ops.saveDiscovery({ slug: 's', title: 't', body: 'b' });
  await ops.listPages({});
  await ops.listSources({});
  await ops.readReceipt({ receiptId: AGENT });

  assert.deepEqual(authorized, [
    'ingest_source',
    'update_wiki',
    'query_wiki',
    'read_page',
    'read_version',
    'save_discovery',
    'list_pages',
    'list_sources',
    'read_receipt',
  ]);
  assert.deepEqual([...authorized].sort(), Object.keys(TOOL_ACTIONS).sort());
  assert.equal(calls.length, 9);

  // A forbidden authorizer prevents the data operation from running at all.
  let ran = false;
  const denied = createAuthorizedOperations(
    {
      ...base,
      readPage: async () => {
        ran = true;
        return {};
      },
    },
    async (toolName) => {
      throw new ToolForbiddenError(actionForTool(toolName) ?? 'unknown');
    },
  );
  await assert.rejects(
    () => denied.readPage({ slug: 's' }),
    (error: unknown) => error instanceof ToolForbiddenError && error.code === 'forbidden',
  );
  assert.equal(ran, false);
});
