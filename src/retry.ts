import { RetryableError } from './errors.js'

export interface RetryOptions {
  /** Extra attempts after the first one. `0` disables retrying. */
  retries: number
  /** Delay before the first retry; doubled for each subsequent one. */
  delayMs: number
  onRetry?: (info: { attempt: number; waitMs: number; error: Error }) => void
  /** Overridable so tests do not actually wait. */
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

/**
 * Runs `operation`, retrying only {@link RetryableError} with exponential
 * backoff. Anything else propagates immediately — a 401 will not get better by
 * asking again.
 */
export async function withRetry<T>(operation: () => Promise<T>, options: RetryOptions): Promise<T> {
  const sleep = options.sleep ?? defaultSleep
  const attempts = Math.max(0, options.retries) + 1

  for (let attempt = 1; ; attempt++) {
    try {
      return await operation()
    } catch (error) {
      if (!(error instanceof RetryableError) || attempt >= attempts) throw error

      const waitMs = options.delayMs * 2 ** (attempt - 1)
      options.onRetry?.({ attempt, waitMs, error })
      await sleep(waitMs)
    }
  }
}
