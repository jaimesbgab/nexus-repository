/**
 * Thrown for problems the user has to fix (bad input, bad credentials, missing
 * repository). Never retried, and reported without a stack trace.
 */
export class ActionError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message)
    this.name = 'ActionError'
  }
}

/** Thrown for transient failures: connection resets, 5xx, 408, 429. */
export class RetryableError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause })
    this.name = 'RetryableError'
  }
}
