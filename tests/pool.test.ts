import { describe, expect, it } from 'vitest'
import { mapWithConcurrency } from '../src/pool.js'

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1))

describe('mapWithConcurrency', () => {
  it('keeps results in input order', async () => {
    const items = [5, 4, 3, 2, 1]
    const results = await mapWithConcurrency(items, 3, async (item) => {
      await new Promise((resolve) => setTimeout(resolve, item))
      return item * 2
    })
    expect(results).toEqual([10, 8, 6, 4, 2])
  })

  it('never exceeds the requested width', async () => {
    let inFlight = 0
    let peak = 0

    await mapWithConcurrency(
      Array.from({ length: 20 }, (_, index) => index),
      4,
      async () => {
        inFlight++
        peak = Math.max(peak, inFlight)
        await tick()
        inFlight--
      },
    )

    expect(peak).toBe(4)
  })

  it('handles an empty list', async () => {
    await expect(mapWithConcurrency([], 4, () => Promise.resolve('x'))).resolves.toEqual([])
  })

  it('propagates the first rejection', async () => {
    await expect(
      mapWithConcurrency([1, 2, 3], 2, (item) =>
        item === 2 ? Promise.reject(new Error('boom')) : Promise.resolve(item),
      ),
    ).rejects.toThrow('boom')
  })

  it('starts no further work after a failure', async () => {
    const seen: number[] = []

    await expect(
      mapWithConcurrency([1, 2, 3, 4, 5], 1, (item) => {
        seen.push(item)
        return item === 2 ? Promise.reject(new Error('boom')) : Promise.resolve(item)
      }),
    ).rejects.toThrow('boom')

    expect(seen).toEqual([1, 2])
  })

  it('waits for in-flight work before rejecting', async () => {
    let running = 0
    let peakAfterFailure = 0

    await expect(
      mapWithConcurrency([1, 2, 3, 4], 4, async (item) => {
        running++
        try {
          if (item === 1) throw new Error('boom')
          await tick()
          await tick()
          return item
        } finally {
          running--
          peakAfterFailure = Math.max(peakAfterFailure, running)
        }
      }),
    ).rejects.toThrow('boom')

    // Every slow sibling has finished by the time the error surfaces.
    expect(running).toBe(0)
    expect(peakAfterFailure).toBeGreaterThan(0)
  })
})
