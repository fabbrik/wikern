/**
 * Response security headers and CSP (NFR-17, NFR-18) — Story 1.10.
 *
 * ── Two different surfaces, two different policies ──────────────────────────
 *
 * The API returns JSON and renders nothing. The web app will render
 * customer-authored wiki content, which is the actual XSS surface. Sending one
 * policy for both means either an API policy loose enough for HTML, or a web
 * policy that breaks the API — so they are separate, and the API's is the strict
 * one because it genuinely needs nothing.
 *
 * ── Why a JSON API still needs a CSP ────────────────────────────────────────
 *
 * A JSON response rendered directly by a browser (a caller pasting an API URL
 * into the address bar) can execute script if the content type is sniffed as
 * HTML. `default-src 'none'` plus `X-Content-Type-Options: nosniff` closes that,
 * and costs nothing on a surface that loads no resources.
 *
 * ── HSTS is conditional on production ──────────────────────────────────────
 *
 * Sending HSTS from a development server over http is at best ignored and at
 * worst pins a developer's browser to https for localhost, which is a
 * memorable afternoon.
 */

import type { FastifyInstance } from 'fastify';

/**
 * The API's policy: it loads nothing, so it permits nothing.
 *
 * `frame-ancestors 'none'` is the modern replacement for X-Frame-Options and is
 * enforced by CSP-aware browsers; the legacy header is sent too because it is
 * still what some scanners and older proxies check.
 */
export const API_CSP = [
  "default-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export interface SecurityHeaderOptions {
  readonly production: boolean;
}

/**
 * Headers sent on every response.
 *
 * Applied in `onSend` for the same reason the FR-212 timing floor is: it is the
 * one hook every response passes through, including errors and 404s. A route
 * that returns early, throws, or is never matched still gets them, so no route
 * can opt out by forgetting.
 */
export function registerSecurityHeaders(app: FastifyInstance, options: SecurityHeaderOptions): void {
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Content-Security-Policy', API_CSP);

    // Stops a browser second-guessing the declared type — the mechanism that
    // turns a JSON response into an HTML one.
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');

    // Referrer would otherwise carry resource identifiers to third parties. On
    // a platform where the path names a tenant's resources, that is a leak.
    reply.header('Referrer-Policy', 'no-referrer');

    // No browser feature is needed by an API.
    reply.header('Permissions-Policy', 'geolocation=(), camera=(), microphone=(), payment=()');

    // Removes the caching ambiguity for authenticated responses; a shared proxy
    // caching one tenant's response and serving it to another is a cross-tenant
    // leak through infrastructure rather than through code.
    reply.header('Cache-Control', 'no-store');

    if (options.production) {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    return payload;
  });
}
