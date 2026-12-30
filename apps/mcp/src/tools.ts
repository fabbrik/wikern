/**
 * MCP tool definitions and argument validation.
 *
 * Kept separate from transport and from SQL so the protocol surface can be
 * tested with a fake operations object. Every tool is a thin wrapper over the
 * framework-neutral @wikern/wiki loop or a read helper from a domain module.
 */

export class ToolInputError extends Error {
  readonly code = 'invalid_arguments' as const;

  constructor(message: string) {
    super(message);
    this.name = 'ToolInputError';
  }
}

export interface IngestSourceArgs {
  readonly title: string;
  readonly content: string;
  readonly contentType?: string;
  readonly uri?: string;
}

export interface UpdateWikiArgs {
  readonly sourceId: string;
  readonly slug?: string;
}

export interface QueryWikiArgs {
  readonly query: string;
  readonly limit?: number;
}

export interface ReadPageArgs {
  readonly slug: string;
}

export interface ReadVersionArgs {
  readonly versionId: string;
}

export interface SaveDiscoveryArgs {
  readonly slug: string;
  readonly title: string;
  readonly body: string;
  readonly expectedVersionId?: string;
}

export interface LimitArgs {
  readonly limit?: number;
}

export interface ReadReceiptArgs {
  readonly receiptId: string;
}

/** Operations the protocol surface delegates to. Implemented over SQL in operations.ts. */
export interface WikiOperations {
  ingestSource(args: IngestSourceArgs): Promise<unknown>;
  updateWiki(args: UpdateWikiArgs): Promise<unknown>;
  queryWiki(args: QueryWikiArgs): Promise<unknown>;
  readPage(args: ReadPageArgs): Promise<unknown>;
  readVersion(args: ReadVersionArgs): Promise<unknown>;
  saveDiscovery(args: SaveDiscoveryArgs): Promise<unknown>;
  listPages(args: LimitArgs): Promise<unknown>;
  listSources(args: LimitArgs): Promise<unknown>;
  readReceipt(args: ReadReceiptArgs): Promise<unknown>;
}

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Readonly<Record<string, unknown>>;
    readonly required?: readonly string[];
    readonly additionalProperties: false;
  };
}

export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: 'ingest_source',
    description:
      'Store a raw source document verbatim and return its source id. ' +
      'Use update_wiki to synthesize or update a wiki page from it.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 500 },
        content: { type: 'string', minLength: 1 },
        contentType: { type: 'string', description: 'Defaults to text/markdown' },
        uri: { type: 'string', description: 'Optional origin of the document' },
      },
      required: ['title', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_wiki',
    description:
      'Synthesize a wiki page from a stored source and apply it as a new immutable page version, ' +
      'recording provenance. Idempotent per source and page. Pass slug to update an existing page.',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string', format: 'uuid' },
        slug: { type: 'string', description: 'Existing page slug to update, or slug for a new page' },
      },
      required: ['sourceId'],
      additionalProperties: false,
    },
  },
  {
    name: 'query_wiki',
    description:
      'Search the wiki and return version-pinned citations plus a retrieval receipt id. ' +
      'The returned passages are the evidence; cite them by index or versionId.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_page',
    description: 'Read the current version of a page by slug, with its sources, links and backlinks.',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string' } },
      required: ['slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_version',
    description: 'Read one exact immutable page version by versionId (for verifying a citation).',
    inputSchema: {
      type: 'object',
      properties: { versionId: { type: 'string', format: 'uuid' } },
      required: ['versionId'],
      additionalProperties: false,
    },
  },
  {
    name: 'save_discovery',
    description:
      'Save a useful finding back into the wiki as a versioned page. ' +
      'If the slug already exists, read the page first and pass expectedVersionId.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        expectedVersionId: { type: 'string', format: 'uuid' },
      },
      required: ['slug', 'title', 'body'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_pages',
    description: 'List current wiki pages, most recently updated first.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 500, default: 50 } },
      additionalProperties: false,
    },
  },
  {
    name: 'list_sources',
    description: 'List preserved source documents, newest first.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 500, default: 50 } },
      additionalProperties: false,
    },
  },
  {
    name: 'read_receipt',
    description: 'Read a retrieval receipt by id to see the exact ordered versions a query returned.',
    inputSchema: {
      type: 'object',
      properties: { receiptId: { type: 'string', format: 'uuid' } },
      required: ['receiptId'],
      additionalProperties: false,
    },
  },
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ToolInputError('arguments must be an object');
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(args: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) throw new ToolInputError(`unknown argument: ${key}`);
  }
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ToolInputError(`${key} must be a non-empty string`);
  }
  return value;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ToolInputError(`${key} must be a non-empty string when supplied`);
  }
  return value;
}

function requireUuid(args: Record<string, unknown>, key: string): string {
  const value = requireString(args, key);
  if (!UUID_RE.test(value)) throw new ToolInputError(`${key} must be a well-formed UUID`);
  return value;
}

function optionalUuid(args: Record<string, unknown>, key: string): string | undefined {
  const value = optionalString(args, key);
  if (value === undefined) return undefined;
  if (!UUID_RE.test(value)) throw new ToolInputError(`${key} must be a well-formed UUID`);
  return value;
}

function optionalLimit(args: Record<string, unknown>, max: number): number | undefined {
  const value = args['limit'];
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new ToolInputError(`limit must be an integer between 1 and ${max}`);
  }
  return value;
}

/**
 * Parse raw MCP arguments into typed args and dispatch to the operations object.
 * Throws ToolInputError for malformed input; protocol.ts turns known errors into
 * tool error results.
 */
export async function dispatchTool(
  operations: WikiOperations,
  name: string,
  rawArgs: unknown,
): Promise<unknown> {
  const args = asObject(rawArgs ?? {});

  switch (name) {
    case 'ingest_source': {
      rejectUnknownKeys(args, ['title', 'content', 'contentType', 'uri']);
      const contentType = optionalString(args, 'contentType');
      const uri = optionalString(args, 'uri');
      return operations.ingestSource({
        title: requireString(args, 'title'),
        content: requireString(args, 'content'),
        ...(contentType !== undefined ? { contentType } : {}),
        ...(uri !== undefined ? { uri } : {}),
      });
    }
    case 'update_wiki': {
      rejectUnknownKeys(args, ['sourceId', 'slug']);
      const slug = optionalString(args, 'slug');
      return operations.updateWiki({
        sourceId: requireUuid(args, 'sourceId'),
        ...(slug !== undefined ? { slug } : {}),
      });
    }
    case 'query_wiki': {
      rejectUnknownKeys(args, ['query', 'limit']);
      const limit = optionalLimit(args, 20);
      return operations.queryWiki({
        query: requireString(args, 'query'),
        ...(limit !== undefined ? { limit } : {}),
      });
    }
    case 'read_page': {
      rejectUnknownKeys(args, ['slug']);
      return operations.readPage({ slug: requireString(args, 'slug') });
    }
    case 'read_version': {
      rejectUnknownKeys(args, ['versionId']);
      return operations.readVersion({ versionId: requireUuid(args, 'versionId') });
    }
    case 'save_discovery': {
      rejectUnknownKeys(args, ['slug', 'title', 'body', 'expectedVersionId']);
      const expectedVersionId = optionalUuid(args, 'expectedVersionId');
      return operations.saveDiscovery({
        slug: requireString(args, 'slug'),
        title: requireString(args, 'title'),
        body: requireString(args, 'body'),
        ...(expectedVersionId !== undefined ? { expectedVersionId } : {}),
      });
    }
    case 'list_pages': {
      rejectUnknownKeys(args, ['limit']);
      const limit = optionalLimit(args, 500);
      return operations.listPages({ ...(limit !== undefined ? { limit } : {}) });
    }
    case 'list_sources': {
      rejectUnknownKeys(args, ['limit']);
      const limit = optionalLimit(args, 500);
      return operations.listSources({ ...(limit !== undefined ? { limit } : {}) });
    }
    case 'read_receipt': {
      rejectUnknownKeys(args, ['receiptId']);
      return operations.readReceipt({ receiptId: requireUuid(args, 'receiptId') });
    }
    default:
      throw new UnknownToolError(name);
  }
}

export class UnknownToolError extends Error {
  readonly toolName: string;

  constructor(toolName: string) {
    super(`unknown tool: ${toolName}`);
    this.name = 'UnknownToolError';
    this.toolName = toolName;
  }
}
