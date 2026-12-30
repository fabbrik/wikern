/**
 * @wikern/governance — public interface.
 *
 * Sole writer (AD-9) of: Review, Approval, Conflict, FreshnessScore, Attestation.
 *
 * Only this file is exported. Implementation lives in ./internal and is not
 * reachable from other packages — see package.json "exports".
 *
 * Story 1.1 creates this boundary. Behaviour arrives in later stories.
 */
export const MODULE_NAME = 'governance' as const;
