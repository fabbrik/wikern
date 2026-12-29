/**
 * Secret handling and rotation (NFR-16) — Story 1.10.
 *
 * ── The requirement that shapes the design ──────────────────────────────────
 *
 * "Supports rotation without redeployment." An environment variable cannot be
 * rotated without restarting the process, because the value is copied into the
 * process at exec time and nothing can change it afterwards. So env vars alone
 * cannot satisfy NFR-16 — the requirement forces an indirection.
 *
 * The indirection is the `_FILE` convention: `DATABASE_URL_FILE=/run/secrets/db`
 * means "the value is in that file". Docker secrets, Kubernetes secret volumes
 * and Vault's agent injector all write secrets to files and update them in place
 * when the secret rotates. Reading through a path makes rotation a file write.
 *
 * `SECRET_FILE` beats `SECRET` when both are set, and that precedence is
 * deliberate: during a migration to managed secrets both will be present, and
 * the managed one is the one that rotates.
 *
 * ── Why values are not cached ───────────────────────────────────────────────
 *
 * A cached secret is a secret that does not rotate. The read is a filesystem
 * call on a tmpfs; making it lazy is a real cost only on a hot path, and no hot
 * path reads secrets — connections are pooled, not re-established per request.
 *
 * ── Redaction ──────────────────────────────────────────────────────────────
 *
 * `redact` exists because the most common way a secret leaks is not a breach; it
 * is an error message. A connection string in a log line is a credential in a
 * log aggregator, which is a system with different access control than the
 * secret store it came from.
 */

import { readFileSync } from 'node:fs';

export class SecretError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecretError';
  }
}

export type EnvSource = Readonly<Record<string, string | undefined>>;

/**
 * Read a secret, preferring the rotatable file form.
 *
 * Returns `undefined` when neither form is set — the caller decides whether the
 * secret is required, because `config.ts` already reports every missing value
 * at once and that behaviour should not be split across two modules.
 *
 * @throws {SecretError} when a `_FILE` path is set but unreadable. Falling back
 * to the inline value there would silently keep using a rotated-away credential.
 */
export function readSecret(env: EnvSource, name: string): string | undefined {
  const path = env[`${name}_FILE`];

  if (path !== undefined && path !== '') {
    let contents: string;
    try {
      contents = readFileSync(path, 'utf8');
    } catch {
      // The path is named; the contents never are.
      throw new SecretError(`${name}_FILE is set to ${path} but the file could not be read`);
    }
    // Trailing newline: `echo secret > file` adds one, and it is the single most
    // common cause of "the password is right but authentication fails".
    const value = contents.replace(/\r?\n$/, '');
    if (value === '') throw new SecretError(`${name}_FILE is set to ${path} but the file is empty`);
    return value;
  }

  const inline = env[name];
  return inline === '' ? undefined : inline;
}

/** True when the secret is in its rotatable form. Reported at startup. */
export function isRotatable(env: EnvSource, name: string): boolean {
  const path = env[`${name}_FILE`];
  return path !== undefined && path !== '';
}

const REDACTED = '[redacted]';

/**
 * Remove credentials from a string that may be logged.
 *
 * Handles the shapes this platform actually produces: connection URIs with
 * userinfo, and `key=value` pairs for secret-ish keys. Not a general-purpose
 * scrubber — a scrubber that claims to catch everything encourages logging
 * things that should not be logged at all.
 */
export function redact(value: string): string {
  return (
    value
      // postgres://user:password@host → postgres://[redacted]@host
      .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/@\s]+@/g, `$1${REDACTED}@`)
      // password=... / client_secret=... / x-api-key: ...
      //
      // The key is matched with an optional PREFIX (`[\w-]*`) because `\bsecret`
      // does not match inside `client_secret` — an underscore is a word
      // character, so there is no boundary there. That gap let the most common
      // OAuth credential name through, and it was only caught because the test
      // used a realistic name rather than a bare one.
      .replace(
        /\b([\w-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key))\s*[=:]\s*("[^"]*"|'[^']*'|[^\s,;&)]+)/gi,
        `$1=${REDACTED}`,
      )
      // Authorization: Bearer <jwt>
      .replace(/\b(bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, `$1 ${REDACTED}`)
  );
}

/**
 * Which configured secrets can rotate without a redeploy.
 *
 * Reported at startup rather than asserted: requiring the file form in
 * development would mean every developer maintains a secrets directory to run
 * the stack, and a control that makes the normal path painful gets disabled.
 * Production deployment templates use the file form; this makes a drift from
 * that visible in the logs on the day it happens.
 */
export function rotationReport(env: EnvSource, names: readonly string[]): {
  readonly rotatable: readonly string[];
  readonly static: readonly string[];
} {
  const rotatable: string[] = [];
  const fixed: string[] = [];
  for (const name of names) (isRotatable(env, name) ? rotatable : fixed).push(name);
  return { rotatable, static: fixed };
}
