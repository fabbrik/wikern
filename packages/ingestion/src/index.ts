/**
 * @waiqi/ingestion — public interface.
 *
 * Sole writer (AD-9) of: Source, Connector, SyncJob, MigrationRun.
 *
 * Only this file is exported. Implementation lives in ./internal and is not
 * reachable from other packages — see package.json "exports".
 *
 * Story 1.1 creates this boundary. Behaviour arrives in later stories.
 */
export const MODULE_NAME = 'ingestion' as const;
