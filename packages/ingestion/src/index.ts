/**
 * @wikern/ingestion — public interface.
 *
 * Sole writer (AD-9) of: source, source_page.
 *
 * Only this file is exported. Implementation lives in ./internal and is not
 * reachable from other packages — see package.json "exports".
 *
 * The source store preserves raw documents by value and records which page
 * versions were derived from them. It does not synthesize wiki content itself:
 * that belongs to the agent platform's synthesis seam and the wiki loop that
 * applies the result through @wikern/knowledge.
 */
export {
  ingestSource,
  readSource,
  listSources,
  linkSourceToVersion,
  sourceAppliedToPage,
  sourcesForPage,
  DEFAULT_CONTENT_TYPE,
  DEFAULT_RELATION,
  MAX_TITLE_LENGTH,
  MAX_CONTENT_LENGTH,
  MAX_URI_LENGTH,
  InvalidSourceError,
  SourceNotFoundError,
  type Source,
  type SourceSummary,
  type SourceActor,
  type SourceActorType,
  type SourcePageLink,
  type IngestSourceInput,
  type IngestSourceResult,
} from './internal/sources.ts';

export const MODULE_NAME = 'ingestion' as const;
