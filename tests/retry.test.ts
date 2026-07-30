import { describe, expect, it, vi } from 'vitest'
import { ActionError, RetryableError } from '../src/errors.js'
import { withRetry } from '../src/retry.js'

const noSleep = (): Promise<void> => Promise.resolve()

describe('withRetry', () => {
  it('returns the first successful result without waiting', async () => {
    const operation = vi.fn().mockResolvedValue('ok')
    await expect(withRetry(operation, { retries: 3, delayMs: 10, sleep: noSleep })).resolves.toBe(
      'ok',
    )
    expect(operation).toHaveBeenCalledOnce()
  })

  it('retries a retryable failure until it succeeds', async () => {
    const operation = vi
      .fn()
      .mockRejectedValueOnce(new RetryableError('503'))
      .mockRejectedValueOnce(new RetryableError('503'))
      .mockResolvedValue('ok')

    await expect(withRetry(operation, { retries: 3, delayMs: 10, sleep: noSleep })).resolves.toBe(
      'ok',
    )
    expect(operation).toHaveBeenCalledTimes(3)
  })

  it('gives up after the configured number of retries', async () => {
    const operation = vi.fn().mockRejectedValue(new RetryableError('503'))

    await expect(withRetry(operation, { retries: 2, delayMs: 10, sleep: noSleep })).rejects.toThrow(
      '503',
    )
    expect(operation).toHaveBeenCalledTimes(3)
  })

  it('does not retry a fatal error', async () => {
    const operation = vi.fn().mockRejectedValue(new ActionError('401'))

    await expect(withRetry(operation, { retries: 5, delayMs: 10, sleep: noSleep })).rejects.toThrow(
      '401',
    )
    expect(operation).toHaveBeenCalledOnce()
  })

  it('backs off exponentially and reports each retry', async () => {
    const waits: number[] = []
    const onRetry = vi.fn()
    const operation = vi
      .fn()
      .mockRejectedValueOnce(new RetryableError('a'))
      .mockRejectedValueOnce(new RetryableError('b'))
      .mockRejectedValueOnce(new RetryableError('c'))
      .mockResolvedValue('ok')

    await withRetry(operation, {
      retries: 3,
      delayMs: 100,
      onRetry,
      sleep: async (ms) => {
        waits.push(ms)
        return Promise.resolve()
      },
    })

    expect(waits).toEqual([100, 200, 400])
    expect(onRetry).toHaveBeenCalledTimes(3)
    expect(onRetry.mock.calls[0]?.[0]).toMatchObject({ attempt: 1, waitMs: 100 })
  })

  it('runs exactly once when retries are disabled', async () => {
    const operation = vi.fn().mockRejectedValue(new RetryableError('503'))
    await expect(withRetry(operation, { retries: 0, delayMs: 10, sleep: noSleep })).rejects.toThrow(
      '503',
    )
    expect(operation).toHaveBeenCalledOnce()
  })
})
