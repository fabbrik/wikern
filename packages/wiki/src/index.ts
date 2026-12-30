/**
 * @wikern/wiki — the framework-neutral wiki loop.
 *
 * This package owns no entities and no tables. It composes the domain modules
 * into the operations an agent surface needs:
 *
 *   ingestWikiSource   → preserve a raw source, attributed
 *   updateWikiFromSource → synthesize a draft and apply it as a new page version
 *   queryWiki          → cited, version-pinned evidence plus a retrieval receipt
 *   saveDiscovery      → write a useful finding back as a versioned page
 *
 * Every operation takes a UnitOfWork, so the caller owns the transaction and the
 * tenant context. MCP (apps/mcp) is the first surface over these functions.
 */
export {
  ingestWikiSource,
  updateWikiFromSource,
  queryWiki,
  saveDiscovery,
  DEFAULT_AGENT_ID,
  InvalidWikiInputError,
  type IngestWikiSourceResult,
  type UpdateWikiInput,
  type UpdateWikiResult,
  type QueryWikiInput,
  type QueryWikiResult,
  type Citation,
  type SaveDiscoveryInput,
  type SaveDiscoveryResult,
  type PlaceLink,
  type WikiActor,
  type WikiActorInput,
} from './internal/loop.ts';

export const MODULE_NAME = 'wiki' as const;
