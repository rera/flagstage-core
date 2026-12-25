/** Run `run` over `items` with at most `limit` in flight. Stop scheduling on failure and drain in-flight writes before cleanup. */
export async function mapLimit<T>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0 || limit < 1) return;
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor];
      cursor += 1;
      if (item === undefined) return;
      try {
        await run(item);
      } catch (error) {
        cursor = items.length;
        throw error;
      }
    }
  });
  try {
    await Promise.all(workers);
  } catch (error) {
    await Promise.allSettled(workers);
    throw error;
  }
}
