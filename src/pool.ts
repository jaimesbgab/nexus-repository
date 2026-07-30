/**
 * Maps `items` through `worker` with at most `limit` in flight, preserving
 * input order in the returned array.
 *
 * On the first failure no further items are started, but work already in flight
 * is awaited before the error is re-thrown. Callers can therefore tear down
 * shared resources (sockets, streams) in a `finally` without cutting off
 * requests that are still running.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  const width = Math.max(1, Math.min(limit, items.length))
  let next = 0
  let failed = false
  let failure: unknown

  const runners = Array.from({ length: width }, async () => {
    while (!failed) {
      const index = next++
      if (index >= items.length) return

      try {
        results[index] = await worker(items[index] as T, index)
      } catch (error) {
        if (!failed) {
          failed = true
          failure = error
        }
        return
      }
    }
  })

  await Promise.all(runners)
  if (failed) throw failure
  return results
}
