import { describe, expect, it } from "vitest";
import { blotCover } from "./bloodBlot.ts";

const N = 128;
describe("blood on the ground", () => {
  it.each([0, 1, 2])("blot %i has a pool in its middle, nothing at its square's border and no hard edge", (seed) => {
    const c = blotCover(seed, N);
    let border = 0,
      most = 0,
      wet = 0,
      step = 0;
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const v = c[j * N + i];
        if (!i || !j || i === N - 1 || j === N - 1) border = Math.max(border, v);
        if (v > 0.5) wet++;
        most = Math.max(most, v);
        if (i) step = Math.max(step, Math.abs(v - c[j * N + i - 1]));
      }
    expect(border).toBe(0);
    expect(most).toBeGreaterThan(0.8);
    expect(wet / (N * N)).toBeGreaterThan(0.06);
    expect(wet / (N * N)).toBeLessThan(0.45);
    expect(step).toBeLessThan(0.75);
  });
  it("no two are alike", () => {
    const [a, b] = [blotCover(0, N), blotCover(1, N)];
    expect(a.reduce((n, v, k) => n + Math.abs(v - b[k]), 0) / a.length).toBeGreaterThan(0.03);
  });
});
