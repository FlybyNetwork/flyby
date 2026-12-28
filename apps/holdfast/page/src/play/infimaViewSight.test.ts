import { describe, expect, it } from "vitest";
import { ringCentre } from "./infimaViewSight.ts";

describe("ringCentre", () => {
  type Flat = { x: number; y: number };
  // Every corner looked at for every place tried.
  const plain = (rear: Flat[], box: { min: Flat; max: Flat }) => {
    let cx = (box.min.x + box.max.x) / 2,
      cy = (box.min.y + box.max.y) / 2,
      r = 0;
    for (let step = 0.002, span = (box.max.y - box.min.y) / 2; step > 1e-6; span = step * 2, step /= 4) {
      const [x0, y0] = [cx, cy];
      for (let x = x0 - Math.min(span, 0.002); x <= x0 + Math.min(span, 0.002); x += step / 4)
        for (let y = y0 - span; y <= y0 + span; y += step) {
          // Closed all round: in each eighth of the turn some corner lies within half as far again.
          const near = new Array(8).fill(Infinity);
          for (const p of rear) {
            const d = Math.hypot(p.x - x, p.y - y),
              k = Math.floor((Math.atan2(p.y - y, p.x - x) / Math.PI + 1) * 4) & 7;
            if (d < near[k]) near[k] = d;
          }
          const m = Math.min(...near);
          if (m > r && Math.max(...near) < 1.5 * m) [cx, cy, r] = [x, y, m];
        }
    }
    return [cx, cy, r];
  };
  const boxOf = (p: Flat[]) => ({
    min: { x: Math.min(...p.map((q) => q.x)), y: Math.min(...p.map((q) => q.y)) },
    max: { x: Math.max(...p.map((q) => q.x)), y: Math.max(...p.map((q) => q.y)) },
  });
  const same = (p: Flat[]) => {
    const box = boxOf(p),
      found = ringCentre(p, box);
    expect(found).toEqual(plain(p, box));
    return found;
  };
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

  it("finds what looking at every corner finds, on rough rings with corners outside them", () => {
    for (let t = 0; t < 12; t++) {
      const found = same(
        Array.from({ length: 200 }, (_, i) => {
          const a = random() * 7,
            d = i % 3 ? 0.004 + random() * 0.0003 : 0.006 + random() * 0.01;
          return { x: t * 1e-4 + Math.cos(a) * d, y: 0.05 + Math.sin(a) * d * (1 + (t % 3) * 0.05) };
        }),
      );
      expect(found[2]).toBeGreaterThan(0.003);
    }
  }, 30_000);

  it("keeps the first of places that tie", () => {
    // Even grids and mirrored rings, whose corners and whose best places lie equally far, each corner also given twice.
    const grid = (gap: number) =>
      Array.from({ length: 81 }, (_, i) => ({ x: ((i % 9) - 4) * gap, y: (Math.floor(i / 9) - 4) * gap }));
    const ring = (x: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        x: x + Math.cos((i * 2 * Math.PI) / n) * 0.004,
        y: Math.sin((i * 2 * Math.PI) / n) * 0.004,
      }));
    const twins = [...ring(-0.001, 32), ...ring(0.001, 32)];
    for (const p of [grid(0.001), grid(0.002), grid(1 / 512), ring(0, 8), ring(0, 32), twins]) {
      const found = same(p);
      expect(same([...p, ...p])).toEqual(found);
      expect(same([...p].reverse())).toEqual(found);
    }
  });

  it("finds none where nothing closes round", () => {
    expect(
      same([
        { x: 0, y: 0 },
        { x: 0.001, y: 0.004 },
        { x: -0.001, y: 0.008 },
      ])[2],
    ).toBe(0);
  });
});
