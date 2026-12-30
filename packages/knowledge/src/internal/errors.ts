/**
 * Domain errors for @wikern/knowledge.
 *
 * These are distinct types rather than one generic error because the API layer
 * maps them to different status codes, and a caller that wants to distinguish
 * "that page does not exist" from "that slug is taken" should not be matching on
 * message strings.
 *
 * Note the deliberate absence of an authorization error. FR-212 requires that a
 * caller who may not see a page receives exactly what they would receive for a
 * page that does not exist — so authorization failures surface as
 * {@link PageNotFoundError}, never as a distinguishable third case. The
 * permission check itself is Story 3.1's; this constraint is recorded here so the
 * error taxonomy does not grow a case that would violate it.
 */

/** A page, or a specific version of one, could not be found in this tenant. */
export class PageNotFoundError extends Error {
  readonly code = 'page_not_found' as const;
  readonly ref: string;

  constructor(ref: string) {
    super(`page not found: ${ref}`);
    this.name = 'PageNotFoundError';
    this.ref = ref;
  }
}

/** The slug is already in use by another page in this tenant. */
export class SlugConflictError extends Error {
  readonly code = 'slug_conflict' as const;
  readonly slug: string;

  constructor(slug: string) {
    super(`slug already in use: ${slug}`);
    this.name = 'SlugConflictError';
    this.slug = slug;
  }
}

/** The input violates a domain rule that the database shape cannot express. */
export class InvalidPageError extends Error {
  readonly code = 'invalid_page' as const;

  constructor(message: string) {
    super(message);
    this.name = 'InvalidPageError';
  }
}

/**
 * An edit was attempted against a version that is no longer current.
 *
 * The edit path takes the version the author believed they were editing and
 * refuses if it has moved. Without this, two agents editing the same page
 * concurrently would both succeed and the loser's change would vanish with no
 * signal — the classic lost update, and considerably worse when the writer is an
 * agent that will confidently report success.
 */
export class StaleEditError extends Error {
  readonly code = 'stale_edit' as const;
  readonly expectedVersionId: string;
  readonly actualVersionId: string;

  constructor(expectedVersionId: string, actualVersionId: string) {
    super(
      `page has changed since it was read: expected current version ${expectedVersionId}, ` +
        `found ${actualVersionId}. Re-read the page and reapply the edit.`,
    );
    this.name = 'StaleEditError';
    this.expectedVersionId = expectedVersionId;
    this.actualVersionId = actualVersionId;
  }
}
