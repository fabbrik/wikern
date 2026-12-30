/**
 * The single error shape for the whole system.
 *
 * Architecture, Consistency Conventions: "One shape: {code, correlationId, retryable}".
 *
 * FR-212 note for later stories: an authorization-driven not-found must be
 * indistinguishable from an absent resource — identical status, body, headers
 * and timing envelope, padded server-side. Nothing in this shape may vary by
 * whether the caller was permitted to see the resource. Story 3.7 enforces it;
 * this type exists so no other shape gets invented first.
 */
export interface ErrorShape {
  readonly code: string;
  readonly correlationId: string;
  readonly retryable: boolean;
}

export class wikernError extends Error implements ErrorShape {
  readonly code: string;
  readonly correlationId: string;
  readonly retryable: boolean;

  constructor(code: string, correlationId: string, retryable = false, message?: string) {
    super(message ?? code);
    this.name = 'wikernError';
    this.code = code;
    this.correlationId = correlationId;
    this.retryable = retryable;
  }

  toJSON(): ErrorShape {
    return { code: this.code, correlationId: this.correlationId, retryable: this.retryable };
  }
}
