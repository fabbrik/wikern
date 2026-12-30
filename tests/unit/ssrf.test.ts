/**
 * NFR-17 — SSRF at the fetch boundary (Story 1.10).
 *
 * wikern fetches customer-supplied URLs by design, so "do not fetch attacker
 * URLs" is not available as advice. Every test below is a real bypass technique;
 * the encoding and IPv6-mapping cases are the ones that defeat naive blocklists.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SsrfError, assertSafeRedirect, assertSafeUrl, isBlockedAddress } from '../../packages/shared/src/index.ts';

/** Deterministic resolver — the check under test must not depend on real DNS. */
const resolves = (...addresses: string[]) => async () => addresses;

// --- the prize --------------------------------------------------------------

test('the cloud metadata endpoint is refused', async () => {
  // 169.254.169.254 returns instance credentials on an unhardened host. This is
  // the single highest-value SSRF target and the reason this module exists.
  await assert.rejects(
    () => assertSafeUrl('http://169.254.169.254/latest/meta-data/', { resolve: resolves('169.254.169.254') }),
    SsrfError,
  );
});

test('the whole link-local range is refused, not just the magic address', async () => {
  // Blocking one provider's magic address invites the next provider's.
  for (const address of ['169.254.0.1', '169.254.170.2', '169.254.255.254']) {
    assert.equal(isBlockedAddress(address), true, address);
  }
});

test('this platform own infrastructure is unreachable through a fetch', async () => {
  for (const target of ['http://postgres:5432/', 'http://valkey:6379/', 'http://127.0.0.1:5432/']) {
    await assert.rejects(() => assertSafeUrl(target, { resolve: resolves('127.0.0.1') }), SsrfError);
  }
});

// --- bypass techniques ------------------------------------------------------

test('IPv4-mapped IPv6 is refused — the most commonly missed bypass', async () => {
  // ::ffff:169.254.169.254 reaches the same host as the v4 address, and a
  // v4-only blocklist waves it straight through.
  assert.equal(isBlockedAddress('::ffff:169.254.169.254'), true);
  assert.equal(isBlockedAddress('::ffff:127.0.0.1'), true);
  await assert.rejects(
    () => assertSafeUrl('http://evil.test/', { resolve: resolves('::ffff:169.254.169.254') }),
    SsrfError,
  );
});

test('NAT64 translation to a private v4 is refused', async () => {
  assert.equal(isBlockedAddress('64:ff9b::10.0.0.1'), true);
});

test('IPv6 loopback, link-local and unique-local are refused', async () => {
  for (const address of ['::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', 'ff02::1']) {
    assert.equal(isBlockedAddress(address), true, address);
  }
});

test('a link-local address with a zone index is still refused', async () => {
  assert.equal(isBlockedAddress('fe80::1%eth0'), true);
});

test('DNS REBINDING: a name resolving to both public and private is refused', async () => {
  // "At least one address is safe" would wave this through, and it is rebinding
  // in its most direct form.
  await assert.rejects(
    () => assertSafeUrl('http://evil.test/', { resolve: resolves('93.184.216.34', '169.254.169.254') }),
    SsrfError,
  );
});

test('the validated ADDRESSES are returned so the caller can pin them', async () => {
  // Validating the hostname and then handing the hostname to fetch re-resolves
  // it, which is exactly the TOCTOU window rebinding exploits.
  const target = await assertSafeUrl('https://example.test/x', { resolve: resolves('93.184.216.34') });
  assert.deepEqual(target.addresses, ['93.184.216.34']);
});

test('a literal private IP in the URL needs no DNS and is still refused', async () => {
  for (const target of ['http://10.0.0.1/', 'http://192.168.1.1/', 'http://172.16.0.1/', 'http://[::1]/']) {
    await assert.rejects(() => assertSafeUrl(target), SsrfError);
  }
});

test('decimal and octal IP encodings do not slip through', async () => {
  // 2130706433 === 127.0.0.1. WHATWG URL parsing normalises these forms, so the
  // check sees the canonical address — asserted rather than assumed, because
  // this is where hand-rolled parsers fail.
  await assert.rejects(() => assertSafeUrl('http://2130706433/'), SsrfError);
  await assert.rejects(() => assertSafeUrl('http://0177.0.0.1/'), SsrfError);
});

// --- scheme and credentials -------------------------------------------------

test('non-HTTP schemes are refused', async () => {
  for (const target of ['file:///etc/passwd', 'gopher://x/', 'ftp://x/', 'data:text/html,x']) {
    await assert.rejects(() => assertSafeUrl(target), SsrfError);
  }
});

test('embedded credentials are refused', async () => {
  // They end up in logs, in Referer headers, and in the remote server's records.
  await assert.rejects(
    () => assertSafeUrl('https://user:pass@example.test/', { resolve: resolves('93.184.216.34') }),
    SsrfError,
  );
});

test('a relative or malformed URL is refused rather than guessed at', async () => {
  for (const target of ['/etc/passwd', 'not a url', '']) {
    await assert.rejects(() => assertSafeUrl(target), SsrfError);
  }
});

// --- redirects --------------------------------------------------------------

test('a redirect to a blocked address is refused', async () => {
  // The redirect target is chosen by the attacker AFTER the first check passed.
  await assert.rejects(
    () =>
      assertSafeRedirect('http://169.254.169.254/', new URL('https://example.test/'), {
        resolve: resolves('169.254.169.254'),
      }),
    SsrfError,
  );
});

test('a RELATIVE redirect is revalidated too', async () => {
  const target = await assertSafeRedirect('/next', new URL('https://example.test/first'), {
    resolve: resolves('93.184.216.34'),
  });
  assert.equal(target.url.toString(), 'https://example.test/next');
});

test('a redirect that downgrades to a non-HTTP scheme is refused', async () => {
  await assert.rejects(
    () => assertSafeRedirect('file:///etc/passwd', new URL('https://example.test/')),
    SsrfError,
  );
});

// --- what must still work ---------------------------------------------------

test('an ordinary public URL is permitted', async () => {
  const target = await assertSafeUrl('https://example.test/wiki/page', { resolve: resolves('93.184.216.34') });
  assert.equal(target.url.hostname, 'example.test');
});

test('a self-hosted internal host can be allowlisted explicitly', async () => {
  // NFR-46: a self-hosted deployment legitimately points a connector at an
  // internal Confluence. The allowlist is empty by default — an allowlist that
  // defaults to permissive is not a control.
  const target = await assertSafeUrl('http://confluence.internal/', { allowHosts: ['confluence.internal'] });
  assert.equal(target.url.hostname, 'confluence.internal');

  await assert.rejects(
    () => assertSafeUrl('http://confluence.internal/', { resolve: resolves('10.0.0.5') }),
    SsrfError,
    'without the allowlist the same host is refused',
  );
});

test('an unresolvable host is refused rather than attempted', async () => {
  await assert.rejects(
    () =>
      assertSafeUrl('https://nx.test/', {
        resolve: async () => {
          throw new Error('NXDOMAIN');
        },
      }),
    SsrfError,
  );
});

test('the error names a policy, never a resolved internal address', async () => {
  // An error echoing the resolved address lets a prober map the internal
  // network one hostname at a time.
  try {
    await assertSafeUrl('http://evil.test/', { resolve: resolves('10.1.2.3') });
    assert.fail('should have thrown');
  } catch (error) {
    assert.ok(error instanceof SsrfError);
    assert.ok(!error.message.includes('10.1.2.3'), 'the resolved address must not leak');
    assert.match(error.message, /blocked address range/);
  }
});
