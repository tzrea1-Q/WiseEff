import { describe, expect, it } from "vitest";
import { nextReviewRowCount } from "./useReviewPageWindow";

describe("review page rendering budget", () => {
  it("finishes every partial page with the fewest balanced batches of at most ten rows", () => {
    for (let total = 1; total <= 50; total++) {
      let count = Math.min(12, total);
      const sizes: number[] = [];
      while (count < total) {
        const next = nextReviewRowCount(count, total);
        expect(next).toBeGreaterThan(count);
        expect(next - count).toBeLessThanOrEqual(10);
        sizes.push(next - count);
        count = next;
      }
      expect(count).toBe(total);
      expect(nextReviewRowCount(count, total)).toBe(total);
      expect(sizes).toHaveLength(Math.ceil(Math.max(0, total - 12) / 10));
      if (sizes.length) expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    }
  });
});
