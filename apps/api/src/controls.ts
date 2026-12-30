/**
 * Which declared controls are actually ENFORCED (FR-167).
 *
 * ── The problem this solves ─────────────────────────────────────────────────
 *
 * Every endpoint declares all eight FR-167 dimensions, and `check-architecture`
 * fails the build if one is missing. That check passes while declared controls
 * can still enforce nothing: `authorization` has no permission service behind
 * it (Story 3.2) and `auditBehavior` is still handler-by-hand.
 *
 * So the contract currently certifies controls that do not exist, and CI reports
 * green. That is worse than having no contract, because a green check reads as
 * coverage. This project has already shipped exactly that failure once: Story
 * 1.6 declared `rateLimit` on every endpoint and enforced none of it.
 *
 * ── The fix ─────────────────────────────────────────────────────────────────
 *
 * Declaration and enforcement become two separate, machine-checked facts:
 *
 *   * the endpoint contract declares INTENT — unchanged, still required
 *   * this table records REALITY, in one place, with the story that changes it
 *   * a control marked enforced must register a real enforcement point, or the
 *     server refuses to start (NFR-34's posture: fail at boot, not in traffic)
 *
 * The failure mode we are designing against is not "someone lies in the table".
 * It is "Story 1.7 lands, the limiter is written, and nobody remembers to flip
 * the flag" — or the reverse, "the flag gets flipped and the wiring is
 * forgotten". Both now stop the process at startup.
 */

export type ControlName = 'auth' | 'authorization' | 'validation' | 'idempotency' | 'rateLimit' | 'audit';

export interface ControlStatus {
  /** Whether the platform actually enforces this control today. */
  readonly enforced: boolean;
  /** The story that makes (or made) it real. Present so the gap has an owner. */
  readonly owner: string;
}

/**
 * The single source of truth. Flipping a value here without wiring the
 * enforcement point is a startup failure, not a silent regression.
 */
export const CONTROL_STATUS: Readonly<Record<ControlName, ControlStatus>> = {
  validation: { enforced: true, owner: 'Story 1.6 — TypeBox schemas derived from the contract' },
  idempotency: { enforced: true, owner: 'Story 1.6 — key stored in the effect transaction' },

  // Honest, and uncomfortable: `auditBehavior` is declared per endpoint, but the
  // audit() call sits inside each handler by hand. A handler that omits it fails
  // nothing. That is the same declared-not-enforced shape as rateLimit, and it
  // only became visible when this table forced the question to be asked
  // dimension by dimension. Closing it means registerEndpoint verifying that a
  // declared audit actually happened.
  audit: { enforced: false, owner: 'Story 1.4 follow-up — handlers call audit() by convention only' },

  auth: { enforced: true, owner: 'Story 2.3 — ADR 0002 bearer credentials + gated header stand-in' },
  authorization: { enforced: true, owner: 'Story 3.2 — ADR 0002 Stage 2 credential scope check in contract preHandler' },
  rateLimit: { enforced: true, owner: 'Story 1.7 — fixed-window limiter, Valkey-backed' },
};

const wired = new Set<ControlName>();

/**
 * Called by the code that actually implements a control.
 *
 * The call has to live next to the enforcement itself — that adjacency is the
 * whole mechanism. A registration sitting in a config file would drift from the
 * behaviour it claims within one story.
 */
export function registerEnforcement(control: ControlName): void {
  wired.add(control);
}

/** Test seam. Never call from application code. */
export function resetEnforcementForTest(): void {
  wired.clear();
}

export class ControlEnforcementError extends Error {
  // A plain field, not a constructor parameter property: Node runs this
  // TypeScript in strip-only mode, which cannot emit the assignment those imply.
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`control enforcement does not match declaration:\n  ${problems.join('\n  ')}`);
    this.name = 'ControlEnforcementError';
    this.problems = problems;
  }
}

/**
 * Refuse to start when the table and the wiring disagree — in EITHER direction.
 *
 * Reporting every problem at once rather than the first, matching `loadConfig`:
 * an operator fixing a boot failure should learn everything that is wrong in one
 * pass, not discover the next problem on the next restart.
 *
 * @throws {ControlEnforcementError}
 */
export function assertEnforcementWired(): void {
  const problems: string[] = [];

  for (const [name, status] of Object.entries(CONTROL_STATUS) as Array<[ControlName, ControlStatus]>) {
    if (status.enforced && !wired.has(name)) {
      problems.push(
        `'${name}' is marked enforced (${status.owner}) but nothing called registerEnforcement('${name}')`,
      );
    }
    if (!status.enforced && wired.has(name)) {
      problems.push(
        `'${name}' has enforcement wired but is still marked unenforced — flip CONTROL_STATUS.${name}.enforced to true`,
      );
    }
  }

  if (problems.length > 0) throw new ControlEnforcementError(problems);
}

/**
 * The controls an endpoint declares but the platform does not yet enforce.
 *
 * Surfaced in the generated documentation so the contract does not misrepresent
 * itself to a consumer reading the API description. A caller planning around a
 * rate limit that is not applied is making a decision on false information.
 */
export function unenforcedControls(contract: {
  readonly authorization: unknown;
  readonly auth: string;
}): ControlName[] {
  const gaps: ControlName[] = [];
  if (contract.auth !== 'public' && !CONTROL_STATUS.auth.enforced) gaps.push('auth');
  if (contract.authorization !== 'none' && !CONTROL_STATUS.authorization.enforced) gaps.push('authorization');
  if (!CONTROL_STATUS.rateLimit.enforced) gaps.push('rateLimit');
  return gaps;
}
