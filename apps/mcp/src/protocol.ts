/**
 * Minimal MCP server over newline-delimited JSON-RPC on stdio.
 *
 * Implements the subset of the Model Context Protocol a tools-only server
 * needs: initialize, ping, tools/list and tools/call. No dependency is carried
 * for the transport because the stdio framing is small and stable, and keeping
 * it local means the protocol surface can be tested without spawning a
 * process or a database.
 *
 * stdout is reserved for protocol messages. Diagnostics go to stderr.
 */

import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import {
  TOOL_DEFINITIONS,
  dispatchTool,
  UnknownToolError,
  type WikiOperations,
} from './tools.ts';

export const SERVER_NAME = 'wikern';
export const SERVER_VERSION = '0.1.0';

/** Most recent first. The server echoes the client's version when it is known. */
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

const JSON_RPC_VERSION = '2.0';
const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

type JsonRpcId = string | number | null;

export interface JsonRpcResponse {
  readonly jsonrpc: '2.0';
  readonly id: JsonRpcId;
  readonly result?: unknown;
  readonly error?: { readonly code: number; readonly message: string };
}

export interface McpServerOptions {
  readonly operations: WikiOperations;
  readonly instructions?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidId(value: unknown): value is JsonRpcId {
  return typeof value === 'string' || typeof value === 'number' || value === null;
}

function result(id: JsonRpcId, value: unknown): JsonRpcResponse {
  return { jsonrpc: JSON_RPC_VERSION, id, result: value };
}

function error(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: JSON_RPC_VERSION, id, error: { code, message } };
}

const KNOWN_TOOLS = new Set(TOOL_DEFINITIONS.map((t) => t.name));

function toolFailure(errorValue: unknown): { content: Array<{ type: 'text'; text: string }>; isError: true } {
  if (isRecord(errorValue)) {
    const code = errorValue['code'];
    const message = errorValue['message'];
    if (typeof code === 'string' && /^[a-z][a-z0-9_]*$/.test(code) && typeof message === 'string') {
      return { content: [{ type: 'text', text: `${code}: ${message}` }], isError: true };
    }
  }
  console.error('mcp tool execution failed:', errorValue);
  return { content: [{ type: 'text', text: 'internal_error: tool execution failed' }], isError: true };
}

export interface McpServer {
  /** Returns null for notifications (no response is sent). */
  handleMessage(message: unknown): Promise<JsonRpcResponse | null>;
}

export function createMcpServer(options: McpServerOptions): McpServer {
  return {
    async handleMessage(message: unknown): Promise<JsonRpcResponse | null> {
      if (!isRecord(message) || message['jsonrpc'] !== JSON_RPC_VERSION || typeof message['method'] !== 'string') {
        return error(null, INVALID_REQUEST, 'invalid JSON-RPC request');
      }

      const rawId = message['id'];
      const isNotification = rawId === undefined;
      if (!isNotification && !isValidId(rawId)) {
        return error(null, INVALID_REQUEST, 'invalid JSON-RPC id');
      }
      const id: JsonRpcId = isNotification ? null : rawId;
      const method = message['method'] as string;
      const params = message['params'];

      if (isNotification) {
        // notifications/initialized and notifications/cancelled need no work.
        return null;
      }

      switch (method) {
        case 'initialize': {
          const requested = isRecord(params) && typeof params['protocolVersion'] === 'string'
            ? params['protocolVersion']
            : undefined;
          const protocolVersion =
            requested !== undefined && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
              ? requested
              : LATEST_PROTOCOL_VERSION;
          return result(id, {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
            ...(options.instructions !== undefined ? { instructions: options.instructions } : {}),
          });
        }

        case 'ping':
          return result(id, {});

        case 'tools/list':
          return result(id, { tools: TOOL_DEFINITIONS });

        case 'tools/call': {
          if (!isRecord(params) || typeof params['name'] !== 'string') {
            return error(id, INVALID_PARAMS, 'tools/call requires a tool name');
          }
          const name = params['name'];
          if (!KNOWN_TOOLS.has(name)) {
            return error(id, INVALID_PARAMS, `unknown tool: ${name}`);
          }
          const args = params['arguments'] ?? {};
          try {
            const output = await dispatchTool(options.operations, name, args);
            return result(id, {
              content: [{ type: 'text', text: JSON.stringify(output) }],
            });
          } catch (thrown) {
            if (thrown instanceof UnknownToolError) {
              return error(id, INVALID_PARAMS, thrown.message);
            }
            return result(id, toolFailure(thrown));
          }
        }

        default:
          return error(id, METHOD_NOT_FOUND, `method not found: ${method}`);
      }
    },
  };
}

/**
 * Run the server over newline-delimited JSON-RPC streams.
 *
 * Messages are processed in order (one awaited call before the next line is
 * read), which keeps responses ordered for clients that correlate by arrival.
 */
export async function runStdioServer(
  input: Readable,
  output: Writable,
  server: McpServer,
): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (line.trim() === '') continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      output.write(`${JSON.stringify(error(null, PARSE_ERROR, 'parse error'))}\n`);
      continue;
    }

    const response = await server.handleMessage(parsed);
    if (response !== null) {
      output.write(`${JSON.stringify(response)}\n`);
    }
  }
}
