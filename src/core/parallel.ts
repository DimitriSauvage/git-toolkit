import pLimit from "p-limit";

export async function mapParallel<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const pool = pLimit(Math.max(1, limit));
  const promises = items.map((item, index) => pool(() => fn(item, index)));
  return Promise.all(promises);
}
