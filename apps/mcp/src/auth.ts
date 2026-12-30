/**
 * MCP authentication and per-tool authorization (ADR 0002 §6 / Stage 3).
 *
 * The stdio server accepts the same tenant-bound agent credentials as the HTTP
 * API, supplied through `WIKERN_AGENT_TOKEN`. The credential's visible tenant
 * prefix opens a tenant-scoped transaction so the hashed secret can be looked
 * up under RLS, and the credential supplies both the tenant and the agent
 * identity (page authorship uses that agent id).
 *
 * Credentials are re-authenticated on every tool call rather than cached at
 * startup, so revocation and expiry take effect for an already-running server.
 * Tool names map to the same action vocabulary the HTTP endpoint contracts use.
 *
 * Local development/test can still launch the server with `--tenant` (and
 * optional `--agent-id`) when `ALLOW_HEADER_TENANT=true`; production refuses
 * that flag in configuration and the CLI rejects it without the flag.
 */

import { withTenant, type PoolLike } from '@wikern/shared';
import {
  InvalidCredentialError,
  allowsAction,
  authenticateCredential,
  parseCredentialToken,
  resolveEffectivePermissionSet,
  type EffectivePermissionSet,
} from '@wikern/identity';
import type { WikiOperations } from './tools.ts';

/** Every MCP tool and the HTTP API action it requires. */
export const TOOL_ACTIONS = {
  ingest_source: 'wiki.source.ingest',
  update_wiki: 'wiki.source.apply',
  query_wiki: 'wiki.query',
  save_discovery: 'wiki.discovery.save',
  list_pages: 'wiki.page.list',
  read_page: 'wiki.page.read',
  read_version: 'wiki.version.read',
  list_sources: 'wiki.source.list',
  read_receipt: 'wiki.receipt.read',
} as const satisfies Readonly<Record<string, string>>;

export type ToolName = keyof typeof TOOL_ACTIONS;

export function actionForTool(toolName: string): string | undefined {
  return (TOOL_ACTIONS as Readonly<Record<string, string>>)[toolName];
}

/** True when the granted scopes permit calling this tool. Fails closed. */
export function isToolAllowed(scopes: readonly string[], toolName: string): boolean {
  const action = actionForTool(toolName);
  if (action === undefined) return false;
  return allowsAction(scopes, action);
}

export type CredentialMcpAuth = {
  readonly mode: 'credential';
  readonly token: string;
  readonly tenantId: string;
  readonly agentId: string;
  readonly credentialId: string;
  readonly scopes: readonly string[];
  readonly authorizationEpoch: number;
};

export type DevHeaderMcpAuth = {
  readonly mode: 'dev-header';
  readonly tenantId: string;
  readonly agentId?: string;
};

export type McpAuth = CredentialMcpAuth | DevHeaderMcpAuth;

export class McpAuthStartupError extends Error {
  readonly code = 'mcp_auth_startup' as const;

  constructor(message: string) {
    super(message);
    this.name = 'McpAuthStartupError';
  }
}

export class ToolForbiddenError extends Error {
  readonly code = 'forbidden' as const;
  readonly action: string;

  constructor(action: string) {
    super(`credential is not allowed to perform ${action}`);
    this.name = 'ToolForbiddenError';
    this.action = action;
  }
}

export class ToolUnauthenticatedError extends Error {
  readonly code = 'unauthenticated' as const;

  constructor() {
    super('credential is invalid, expired, or revoked');
    this.name = 'ToolUnauthenticatedError';
  }
}

export interface ResolveMcpAuthInput {
  readonly pool: PoolLike;
  readonly agentToken: string | undefined;
  readonly allowHeaderTenant: boolean;
  readonly tenantId: string | undefined;
  readonly agentId: string | undefined;
}

/**
 * Decide how the server authenticates requests. A credential is the supported
 * mode; `--tenant` is a gated local-development stand-in only. Never echoes the
 * token in an error message.
 */
export async function resolveMcpAuth(input: ResolveMcpAuthInput): Promise<McpAuth> {
  const { pool, agentToken, allowHeaderTenant, tenantId, agentId } = input;

  if (agentToken !== undefined) {
    if (tenantId !== undefined || agentId !== undefined) {
      throw new McpAuthStartupError(
        '--tenant and --agent-id cannot be combined with WIKERN_AGENT_TOKEN — the credential supplies tenant and agent',
      );
    }
    const parsed = parseCredentialToken(agentToken);
    if (parsed === null) {
      throw new McpAuthStartupError('WIKERN_AGENT_TOKEN is malformed; refusing to start');
    }
    try {
      const resolved = await withTenant(pool, parsed.tenantId, async (uow) => {
        const authenticated = await authenticateCredential(uow, agentToken);
        const permissions = await resolveEffectivePermissionSet(uow, {
          kind: 'agent',
          agentId: authenticated.agentId,
          credentialId: authenticated.credentialId,
          credentialScopes: authenticated.scopes,
        });
        return { authenticated, permissions };
      });
      return {
        mode: 'credential',
        token: agentToken,
        tenantId: resolved.authenticated.tenantId,
        agentId: resolved.authenticated.agentId,
        credentialId: resolved.authenticated.credentialId,
        scopes: resolved.authenticated.scopes,
        authorizationEpoch: resolved.permissions.authorizationEpoch,
      };
    } catch (error) {
      if (error instanceof InvalidCredentialError) {
        throw new McpAuthStartupError('WIKERN_AGENT_TOKEN is invalid, expired, or revoked; refusing to start');
      }
      throw error;
    }
  }

  if (!allowHeaderTenant) {
    throw new McpAuthStartupError(
      'WIKERN_AGENT_TOKEN is required for the MCP server — --tenant is only allowed with ALLOW_HEADER_TENANT=true in local development/test',
    );
  }
  if (tenantId === undefined) {
    throw new McpAuthStartupError(
      '--tenant is required when WIKERN_AGENT_TOKEN is not set and ALLOW_HEADER_TENANT=true',
    );
  }
  return {
    mode: 'dev-header',
    tenantId,
    ...(agentId !== undefined ? { agentId } : {}),
  };
}

export type ToolAuthorizer = (toolName: string) => Promise<void>;

/** Re-authenticate and check scopes before each tool call on a credential. */
export function createToolAuthorizer(pool: PoolLike, auth: McpAuth): ToolAuthorizer {
  return async (toolName) => {
    const action = actionForTool(toolName);
    if (action === undefined) {
      throw new Error(`no action is mapped for tool: ${toolName}`);
    }
    // The gated development tenant stand-in has no credential to check, matching
    // the HTTP API's header fallback in local development/test.
    if (auth.mode !== 'credential') return;

    let permissions: EffectivePermissionSet;
    try {
      permissions = await withTenant(pool, auth.tenantId, async (uow) => {
        const authenticated = await authenticateCredential(uow, auth.token);
        return resolveEffectivePermissionSet(uow, {
          kind: 'agent',
          agentId: authenticated.agentId,
          credentialId: authenticated.credentialId,
          credentialScopes: authenticated.scopes,
        });
      });
    } catch (error) {
      if (error instanceof InvalidCredentialError) throw new ToolUnauthenticatedError();
      throw error;
    }
    if (!permissions.allows(action)) throw new ToolForbiddenError(action);
  };
}

/**
 * Wrap the SQL operations so every tool invocation passes through the
 * authorizer before touching data. The protocol layer still validates arguments
 * first and turns the typed errors into tool error results.
 */
export function createAuthorizedOperations(
  base: WikiOperations,
  authorize: ToolAuthorizer,
): WikiOperations {
  return {
    async ingestSource(args) {
      await authorize('ingest_source');
      return base.ingestSource(args);
    },
    async updateWiki(args) {
      await authorize('update_wiki');
      return base.updateWiki(args);
    },
    async queryWiki(args) {
      await authorize('query_wiki');
      return base.queryWiki(args);
    },
    async readPage(args) {
      await authorize('read_page');
      return base.readPage(args);
    },
    async readVersion(args) {
      await authorize('read_version');
      return base.readVersion(args);
    },
    async saveDiscovery(args) {
      await authorize('save_discovery');
      return base.saveDiscovery(args);
    },
    async listPages(args) {
      await authorize('list_pages');
      return base.listPages(args);
    },
    async listSources(args) {
      await authorize('list_sources');
      return base.listSources(args);
    },
    async readReceipt(args) {
      await authorize('read_receipt');
      return base.readReceipt(args);
    },
  };
}
