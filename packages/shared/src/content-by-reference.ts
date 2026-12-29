/**
 * NFR-24 — the audit stores content by reference and hash, NEVER by value.
 *
 * ── Why this is a runtime check and not a lint rule ─────────────────────────
 *
 * The requirement is about the VALUES that reach the ledger, and a static rule
 * can only see the shapes in the source. `audit({ afterHash: doc.body })`
 * type-checks, reads correctly, passes every existing check, and puts a
 * document's full text into permanent, immutable, 400-day-retained storage that
 * is append-only by design — so it cannot be removed afterwards. That is the
 * exact failure NFR-24 exists to prevent, and it is invisible to inspection.
 *
 * The 128-character cap in `assertThinPayload` was standing in for this. It is a
 * proxy: it happens to reject a long document, and it happily accepts a short
 * one. "Short" and "not content" are different properties.
 *
 * ── What is actually enforced ──────────────────────────────────────────────
 *
 * Two things a caller cannot get wrong by accident:
 *
 *   1. Anything named as a digest must BE a digest — 64 lowercase hex characters.
 *      A hash field holding a prose snippet is caught even when the snippet is
 *      short enough to slip past a length bound.
 *
 *   2. `changedFields` must hold field NAMES. A plausible identifier is short,
 *      has no spaces, and is not a sentence. Values fail all three.
 */

/** SHA-256 rendered lowercase hex, which is what `computeRecordHash` produces. */
const DIGEST_RE = /^[0-9a-f]{64}$/;

/**
 * A conservative identifier shape: `name`, `retention_days`, `profile.email`.
 * Deliberately narrow — a false positive here is a caller being told to pass a
 * field name, which is what the requirement says to do anyway.
 */
const FIELD_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/;

export class ContentByValueError extends Error {
  readonly field: string;

  constructor(field: string, reason: string) {
    super(`NFR-24: ${field} ${reason}. Audit records reference content by hash, never by value.`);
    this.name = 'ContentByValueError';
    this.field = field;
  }
}

/**
 * @throws {ContentByValueError} when a digest field is not a digest.
 */
export function assertDigest(field: string, value: string | undefined): void {
  if (value === undefined) return;
  if (!DIGEST_RE.test(value)) {
    throw new ContentByValueError(
      field,
      `is not a SHA-256 digest (expected 64 lowercase hex characters, got ${value.length} characters)`,
    );
  }
}

/**
 * @throws {ContentByValueError} when an entry looks like a value rather than a
 * field name.
 */
export function assertFieldNames(fields: readonly string[] | undefined): void {
  if (fields === undefined) return;
  for (const field of fields) {
    if (!FIELD_NAME_RE.test(field)) {
      throw new ContentByValueError(
        'changedFields',
        `contains ${JSON.stringify(field.slice(0, 40))}, which is not a field name`,
      );
    }
  }
}
