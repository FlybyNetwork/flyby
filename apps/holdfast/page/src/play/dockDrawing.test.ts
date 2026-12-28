import { describe, expect, it, vi } from "vitest";
import { YARD } from "../sim/dock.ts";
import { drawDock, framed, onFrame, sorted, type Spot } from "./dockDrawing.ts";

const block = (kind: string, a: Spot, b: Spot) => ({ kind, a, b });

describe("the dock as a drawing", () => {
  it("draws what stands behind first, whatever order it comes in", () => {
    // North of it, west of it, and under it: all behind the one in the middle.
    const mid = block("mid", [0, 0, 0], [6, 2, 3]),
      others = [
        block("north", [0, -3, 0], [6, -1, 3]),
        block("west", [-8, 0, 0], [-2, 2, 3]),
        block("under", [0, 0, -3], [6, 2, 0]),
      ];
    for (const list of [
      [mid, ...others],
      [...others, mid],
      [others[1], mid, others[2], others[0]],
    ])
      expect(sorted(list).at(-1)!.kind).toBe("mid");
  });
  it("ends for pieces that stand in each other, and loses none", () => {
    const a = block("a", [0, 0, 0], [4, 4, 4]),
      b = block("b", [1, 1, 1], [5, 5, 3]);
    expect(sorted([a, b, a]).length).toBe(3);
  });
  it("keeps the whole yard in the picture at the sizes of a computer and a phone", () => {
    for (const [w, h] of [
      [1005, 780],
      [370, 242],
    ]) {
      const f = framed(w, h);
      for (const x of [YARD[0], YARD[1]])
        for (const s of [YARD[2], YARD[3]]) {
          const [px, py] = onFrame(f, [Math.min(x, 64), s, 0]);
          expect([px >= 0, px <= w, py >= 0, py <= h], `${w}: ${x} ${s}`).toEqual([true, true, true, true]);
        }
    }
  });
  it("draws from the game's own layout, with no line to nowhere", () => {
    const at: number[] = [];
    const g = new Proxy({} as Record<string, unknown>, {
      get: (o, k: string) => (k === "moveTo" || k === "lineTo" ? (x: number, y: number) => void at.push(x, y) : (o[k] ?? vi.fn())),
      set: (o, k: string, v) => ((o[k] = v), true),
    });
    drawDock(g as unknown as CanvasRenderingContext2D, framed(900, 600));
    expect(at.length).toBeGreaterThan(5000);
    expect(at.every(Number.isFinite)).toBe(true);
  });
});
