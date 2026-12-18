import { describe, expect, it } from "vitest";
import { mapParallel } from "../../src/core/parallel.js";

describe("mapParallel", () => {
  it("preserves input order with varying task durations", async () => {
    const items = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const result = await mapParallel(items, 4, async (n) => {
      // Real timers are the subject here: p-limit scheduling cannot be driven
      // by fake timers, and reversed durations force out-of-order completion.
      await new Promise((r) => setTimeout(r, (10 - n) * 15));
      return n * 2;
    });
    expect(result).toEqual(items.map((n) => n * 2));
  });

  it("never exceeds the concurrency limit", async () => {
    let active = 0;
    let maxActive = 0;
    const items = Array.from({ length: 12 }, (_, i) => i);
    await mapParallel(items, 3, async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      // Real hold time is required to observe the pool's concurrency cap.
      await new Promise((r) => setTimeout(r, 20));
      active--;
      return true;
    });
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it("rethrows the first error", async () => {
    await expect(
      mapParallel([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error("boom");
        return n;
      }),
    ).rejects.toThrow("boom");
  });

  it("handles an empty item list", async () => {
    await expect(mapParallel([], 4, async () => 1)).resolves.toEqual([]);
  });
});
