/**
 * UUIDv7 identifier generation.
 *
 * Architecture, Consistency Conventions: "UUIDv7 primary keys."
 * v7 is time-ordered, which keeps B-tree inserts sequential and makes
 * identifiers sortable by creation time without a separate column.
 *
 * Opaque external identifiers for exclusion records (FR-234) are a different
 * concern and are NOT this function — they must not be resolvable or ordered.
 */
const RANDOM_BYTES = 10;

export function newId(now: number = Date.now()): string {
  const bytes = new Uint8Array(16);

  // 48-bit big-endian millisecond timestamp
  const ts = BigInt(now);
  for (let i = 0; i < 6; i += 1) {
    bytes[i] = Number((ts >> BigInt(8 * (5 - i))) & 0xffn);
  }

  crypto.getRandomValues(bytes.subarray(6, 6 + RANDOM_BYTES));

  // version 7
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  // RFC 4122 variant
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
