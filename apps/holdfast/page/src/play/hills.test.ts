import { describe, expect, it } from "vitest";
import { beyondGeometry } from "./hills.ts";
import { TEST_HILLS, terrainHeight } from "../sim/terrain.ts";
import { ISLAND } from "../sim/island.ts";

describe("the country beyond the hills", () => {
  it("has no triangle edge longer than 60 m", () => {
    const geo = beyondGeometry({ ...TEST_HILLS, grid: { ...ISLAND, h: new Float64Array(ISLAND.nx * ISLAND.nz) } }),
      pos = geo.getAttribute("position"),
      index = geo.getIndex()!;
    let longest = 0;
    for (let i = 0; i < index.count; i += 3) {
      for (let k = 0; k < 3; k++) {
        const a = index.getX(i + k),
          b = index.getX(i + ((k + 1) % 3));
        longest = Math.max(
          longest,
          Math.hypot(pos.getX(a) - pos.getX(b), pos.getY(a) - pos.getY(b), pos.getZ(a) - pos.getZ(b)),
        );
      }
    }
    expect(longest).toBeLessThan(60);
  });

  it("is drawn as the ground the rules read: every triangle, at its corners and inside, on steep cells and gentle", () => {
    // Rough ground with sheer steps in it; heights kept above the sea so no cell is left out.
    const h = Float64Array.from(
      { length: ISLAND.nx * ISLAND.nz },
      (_, k) => Math.sin(k * 0.37) * 3 + (k % 7 === 0 ? 14 : 0) + (Math.floor(k / ISLAND.nx) % 9 === 0 ? 9 : 0),
    );
    const spec = { ...TEST_HILLS, grid: { ...ISLAND, h } },
      geo = beyondGeometry(spec),
      pos = geo.getAttribute("position"),
      index = geo.getIndex()!;
    let worst = 0;
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => index.getX(i + k));
      for (const [wa, wb, wc] of [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
        [1 / 3, 1 / 3, 1 / 3],
        [0.6, 0.3, 0.1],
      ]) {
        const at = (get: (k: number) => number) => get(a) * wa + get(b) * wb + get(c) * wc;
        worst = Math.max(
          worst,
          Math.abs(
            at((k) => pos.getY(k)) -
              terrainHeight(
                spec,
                at((k) => pos.getX(k)),
                at((k) => pos.getZ(k)),
              ),
          ),
        );
      }
    }
    expect(index.count / 3).toBeGreaterThan(400_000);
    // The mesh holds 32-bit floats.
    expect(worst).toBeLessThan(1e-3);
  }, 30_000);
});
