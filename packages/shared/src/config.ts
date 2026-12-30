/**
 * The single typed configuration module.
 *
 * NFR-34: "Configuration validated at startup; the service refuses to start on
 * invalid configuration rather than degrading silently."
 *
 * RULE: `process.env` is read HERE AND NOWHERE ELSE. The architecture check in
 * `infrastructure/ci/check-architecture.ts` fails the build on any other access.
 * Reading env vars ad hoc is how a service ends up half-configured at runtime
 * instead of refusing to start.
 *
 * AD-6: the request path and the worker path get DIFFERENT database credentials.
 * `databaseUrl` is the RLS-respecting role. `workerDatabaseUrl` is the
 * RLS-bypassing role and is resolved only when role === 'worker'. An api or web
 * process cannot obtain it from this module even if the variable is set.
 */

export type ProcessRole = 'api' | 'web' | 'worker' | 'mcp';

export interface Config {
  readonly role: ProcessRole;
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly logLevel: 'debug' | 'info' | 'warn' | 'error';
  /** RLS-respecting credential. Safe on any request path. */
  readonly databaseUrl: string;
  /**
   * RLS-BYPASSING credential. Present only for role === 'worker' (AD-6).
   * Never reachable from a process serving user-facing data.
   */
  readonly workerDatabaseUrl: string | undefined;
  readonly valkeyUrl: string;
  readonly objectStorage: {
    readonly endpoint: string;
    readonly bucket: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
  };
  readonly port: number;
  /**
   * Development-only: derive the tenant from a request header because
   * authentication does not exist until Story 2.3.
   *
   * This is a complete authorization bypass if enabled, so it is refused
   * outright in production rather than merely discouraged.
   */
  readonly allowHeaderTenant: boolean;
  /**
   * Optional scoped agent bearer credential for the stdio MCP server (role
   * `mcp` only). Never logged or echoed in configuration errors.
   */
  readonly agentToken: string | undefined;
}

export class ConfigError extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(
      `Invalid configuration — refusing to start.\n` +
        problems.map((p) => `  - ${p}`).join('\n') +
        `\n\nSee .env.example for the expected values.`,
    );
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

type Env = Record<string, string | undefined>;

function requireString(env: Env, key: string, problems: string[]): string {
  const value = env[key];
  if (value === undefined || value.trim() === '') {
    problems.push(`${key} is required but was not set`);
    return '';
  }
  return value;
}

function requireUrl(env: Env, key: string, problems: string[], protocols: readonly string[]): string {
  const value = requireString(env, key, problems);
  if (value === '') return '';
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    problems.push(`${key} is not a valid URL (got "${redact(value)}")`);
    return value;
  }
  if (!protocols.includes(parsed.protocol)) {
    problems.push(`${key} must use one of ${protocols.join(', ')} (got "${parsed.protocol}")`);
  }
  return value;
}

function requirePort(env: Env, key: string, problems: string[], fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    problems.push(`${key} must be an integer between 1 and 65535 (got "${raw}")`);
    return fallback;
  }
  return value;
}

function requireEnum<T extends string>(
  env: Env,
  key: string,
  allowed: readonly T[],
  fallback: T,
  problems: string[],
): T {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  if (!(allowed as readonly string[]).includes(raw)) {
    problems.push(`${key} must be one of ${allowed.join(' | ')} (got "${raw}")`);
    return fallback;
  }
  return raw as T;
}

/** Never echo a credential back in an error message. */
function redact(value: string): string {
  return value.length <= 8 ? '***' : `${value.slice(0, 4)}***${value.slice(-2)}`;
}

/**
 * Validate and freeze configuration. Throws {@link ConfigError} listing EVERY
 * problem found — not just the first — so a developer fixes one round of errors
 * rather than discovering them one restart at a time.
 */
export function loadConfig(role: ProcessRole, env: Env = process.env): Config {
  const problems: string[] = [];

  const nodeEnv = requireEnum(env, 'NODE_ENV', ['development', 'test', 'production'] as const, 'development', problems);
  const logLevel = requireEnum(env, 'LOG_LEVEL', ['debug', 'info', 'warn', 'error'] as const, 'info', problems);

  const databaseUrl = requireUrl(env, 'DATABASE_URL', problems, ['postgres:', 'postgresql:']);
  const valkeyUrl = requireUrl(env, 'VALKEY_URL', problems, ['redis:', 'rediss:', 'valkey:']);

  // AD-6 — only the worker may hold the RLS-bypassing credential.
  let workerDatabaseUrl: string | undefined;
  if (role === 'worker') {
    workerDatabaseUrl = requireUrl(env, 'WORKER_DATABASE_URL', problems, ['postgres:', 'postgresql:']);
    if (workerDatabaseUrl !== '' && workerDatabaseUrl === databaseUrl) {
      problems.push(
        'WORKER_DATABASE_URL must differ from DATABASE_URL — AD-6 requires the ' +
          'RLS-bypassing credential to be a separate role on a separate pool',
      );
    }
  } else if (env['WORKER_DATABASE_URL'] !== undefined && env['WORKER_DATABASE_URL'] !== '') {
    problems.push(
      `WORKER_DATABASE_URL must not be set for role "${role}" — AD-6 requires the ` +
        'RLS-bypassing credential to be unreachable from request paths',
    );
  }

  const objectStorage = {
    endpoint: requireUrl(env, 'OBJECT_STORAGE_ENDPOINT', problems, ['http:', 'https:']),
    bucket: requireString(env, 'OBJECT_STORAGE_BUCKET', problems),
    accessKeyId: requireString(env, 'OBJECT_STORAGE_ACCESS_KEY_ID', problems),
    secretAccessKey: requireString(env, 'OBJECT_STORAGE_SECRET_ACCESS_KEY', problems),
  } as const;

  const port = requirePort(env, 'PORT', problems, role === 'api' || role === 'mcp' ? 3001 : 3000);

  const allowHeaderTenant = env['ALLOW_HEADER_TENANT'] === 'true';
  if (allowHeaderTenant && nodeEnv === 'production') {
    problems.push(
      'ALLOW_HEADER_TENANT must not be enabled in production — it lets any caller name any ' +
        'tenant, which is a complete authorization bypass. It exists only until authentication ' +
        'lands in Story 2.3.',
    );
  }

  let agentToken: string | undefined;
  if (role === 'mcp') {
    const raw = env['WIKERN_AGENT_TOKEN'];
    if (raw !== undefined && raw.trim() !== '') agentToken = raw.trim();
  }

  if (problems.length > 0) throw new ConfigError(problems);

  return Object.freeze({
    role,
    nodeEnv,
    logLevel,
    databaseUrl,
    workerDatabaseUrl,
    valkeyUrl,
    objectStorage,
    port,
    allowHeaderTenant,
    agentToken,
  });
}
