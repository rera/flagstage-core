/** Run `run` over `items` with at most `limit` in flight. Rejects on the first failure. */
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
      await run(item);
    }
  });
  await Promise.all(workers);
}
