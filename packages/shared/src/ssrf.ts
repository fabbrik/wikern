/**
 * SSRF defence at the fetch boundary (NFR-17) — Story 1.10.
 *
 * ── Why this is not generic AppSec boilerplate here ─────────────────────────
 *
 * wikern fetches customer-supplied URLs **by design**: connectors pull from
 * Confluence, Drive, Slack and GitHub, and webhooks post to customer endpoints.
 * "Do not fetch attacker-controlled URLs" is not available as advice — fetching
 * them is the product. So the control has to be a real allow/deny decision made
 * on every fetch, not a policy.
 *
 * The prize for an attacker is the cloud metadata endpoint (169.254.169.254),
 * which on an unhardened instance returns credentials. After that: internal
 * services with no authentication because "they are not reachable from the
 * internet", and this platform's own Postgres and Valkey.
 *
 * ── The DNS rebinding problem, which is the whole difficulty ────────────────
 *
 * Validating the hostname is not enough. An attacker controls their own DNS, so
 * `evil.example.com` can resolve to a public address when checked and to
 * 169.254.169.254 a millisecond later when fetched. Checking the name and then
 * fetching the name is a time-of-check/time-of-use bug with a very short window
 * and a very motivated adversary.
 *
 * The mitigation is to **resolve once, validate the resolved addresses, and then
 * connect to the address that was validated** — never re-resolve. `assertSafeUrl`
 * returns the vetted addresses precisely so the caller can pin them; a caller
 * that validates and then hands the hostname to `fetch` has not been protected.
 * That obligation is stated here because it cannot be enforced by this function.
 *
 * ── Redirects ──────────────────────────────────────────────────────────────
 *
 * A redirect is a fresh URL chosen by the attacker after the check passed, so
 * every hop must be revalidated. Callers must not use automatic redirect
 * following.
 */

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export class SsrfError extends Error {
  readonly url: string;

  constructor(url: string, reason: string) {
    // The reason is safe to surface to an operator; it names a policy, never a
    // resolved internal address, so a probe cannot use the error text to map
    // the internal network.
    super(`refusing to fetch ${url}: ${reason}`);
    this.name = 'SsrfError';
    this.url = url;
  }
}

/** Only these reach the network. `file:`, `gopher:` and `ftp:` are classic pivots. */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Blocked IPv4 ranges, as [network, prefix length].
 *
 * Link-local (169.254/16) covers the cloud metadata endpoint on AWS, GCP and
 * Azure alike, which is why it is listed rather than special-cased: blocking one
 * magic address invites the next provider's magic address.
 */
const BLOCKED_V4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local — cloud metadata lives here
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, includes broadcast
];

function v4ToInt(address: string): number {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return -1;
  return ((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!;
}

function isBlockedV4(address: string): boolean {
  const value = v4ToInt(address);
  if (value < 0) return true; // unparseable is not a reason to permit
  return BLOCKED_V4.some(([network, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) === (v4ToInt(network) & mask);
  });
}

function isBlockedV6(address: string): boolean {
  const normalised = address.toLowerCase().split('%')[0]!; // strip zone index

  if (normalised === '::' || normalised === '::1') return true; // unspecified, loopback
  if (normalised.startsWith('fe8') || normalised.startsWith('fe9')) return true; // link-local
  if (normalised.startsWith('fea') || normalised.startsWith('feb')) return true; // link-local
  if (normalised.startsWith('fc') || normalised.startsWith('fd')) return true; // unique local
  if (normalised.startsWith('ff')) return true; // multicast

  // IPv4-mapped (::ffff:169.254.169.254) reaches the same host as the v4
  // address — the single most commonly missed bypass in a v4-only blocklist.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(normalised);
  if (mapped !== null) return isBlockedV4(mapped[1]!);

  // NAT64 (64:ff9b::/96) translates to a v4 destination.
  const nat64 = /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/.exec(normalised);
  if (nat64 !== null) return isBlockedV4(nat64[1]!);

  return false;
}

/** True when an address must not be connected to. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isBlockedV4(address);
  if (family === 6) return isBlockedV6(address);
  return true; // not an IP at all — refuse rather than guess
}

export interface SafeTarget {
  readonly url: URL;
  /** Vetted addresses. Connect to ONE OF THESE, never re-resolve the hostname. */
  readonly addresses: readonly string[];
}

export interface SsrfOptions {
  /** Injected in tests. Production uses DNS. */
  readonly resolve?: (hostname: string) => Promise<readonly string[]>;
  /**
   * Hostnames permitted despite resolving to a blocked range.
   *
   * Exists for self-hosted deployments (NFR-46) where a connector legitimately
   * points at an internal Confluence. Empty by default: an allowlist that
   * defaults to permissive is not a control.
   */
  readonly allowHosts?: readonly string[];
}

async function defaultResolve(hostname: string): Promise<readonly string[]> {
  const results = await lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => r.address);
}

/**
 * Validate a customer-supplied URL and return the addresses it may be fetched at.
 *
 * @throws {SsrfError} for a disallowed scheme, embedded credentials, or any
 * address in a blocked range.
 */
export async function assertSafeUrl(raw: string, options: SsrfOptions = {}): Promise<SafeTarget> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfError(raw, 'not a valid absolute URL');
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new SsrfError(raw, `protocol ${url.protocol} is not permitted`);
  }

  // Credentials in a URL are exfiltration bait: they end up in logs, in redirect
  // Referer headers, and in whatever the remote server records.
  if (url.username !== '' || url.password !== '') {
    throw new SsrfError(raw, 'embedded credentials are not permitted');
  }

  if (options.allowHosts?.includes(url.hostname) === true) {
    return { url, addresses: [] };
  }

  // A literal IP in the URL needs no DNS, and must still be checked.
  if (isIP(url.hostname) !== 0) {
    if (isBlockedAddress(url.hostname)) throw new SsrfError(raw, 'resolves to a blocked address range');
    return { url, addresses: [url.hostname] };
  }

  let addresses: readonly string[];
  try {
    addresses = await (options.resolve ?? defaultResolve)(url.hostname);
  } catch {
    throw new SsrfError(raw, 'hostname could not be resolved');
  }

  if (addresses.length === 0) throw new SsrfError(raw, 'hostname resolved to no addresses');

  // EVERY address must pass. A name resolving to one public and one private
  // address is a rebinding attack in its most direct form, and "at least one is
  // safe" would wave it through.
  if (addresses.some(isBlockedAddress)) {
    throw new SsrfError(raw, 'resolves to a blocked address range');
  }

  return { url, addresses };
}

/**
 * Validate the next hop of a redirect.
 *
 * A redirect target is a fresh URL chosen by the attacker AFTER the original
 * check passed, so it gets the full check again. Callers must disable automatic
 * redirect following and route each hop through here.
 */
export async function assertSafeRedirect(
  location: string,
  from: URL,
  options: SsrfOptions = {},
): Promise<SafeTarget> {
  // Relative redirects resolve against the previous URL, which was itself
  // validated — but the result still gets the full check, because a relative
  // redirect can change scheme or port.
  const absolute = new URL(location, from).toString();
  return assertSafeUrl(absolute, options);
}
