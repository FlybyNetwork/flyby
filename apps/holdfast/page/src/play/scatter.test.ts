import { describe, expect, it } from "vitest";
import {
  coverFor,
  coverNear,
  COVER_CELL,
  COVER_REACH,
  COVER_STEP,
  fillCover,
  packCover,
  placeScatter,
  PLANT_FAR,
  PLANT_FADE,
} from "./scatter.ts";
import { ISLAND as GRID } from "../sim/island.ts";
import { TEST_HILLS } from "../sim/terrain.ts";

describe("ground cover", () => {
  it("looks at grass only in the cells its own reach touches, and at ferns and shrubs three times as far, missing none in reach", () => {
    // A tuft and a fern every 4 m over 400 m square, binned and packed as the game does it: seven numbers each.
    const lists = [new Map<number, number[]>(), new Map<number, number[]>()];
    for (let x = -200; x < 200; x += 4)
      for (let z = -200; z < 200; z += 4)
        for (const [k, type] of [
          [0, 0],
          [1, 2],
        ]) {
          const key = Math.floor(x / COVER_CELL) * 4096 + Math.floor(z / COVER_CELL);
          if (!lists[k].has(key)) lists[k].set(key, []);
          lists[k].get(key)!.push(type, x + 1, 0, z + 1, 0, 1, 0);
        }
    const [grass, plants] = lists.map((m) => new Map([...m].map(([key, l]) => [key, Float64Array.from(l)])));
    for (const [px, pz, reach] of [
      [3, -5, 26],
      [-41.5, 60.2, 39],
      [0, 0, 13],
    ]) {
      const seen = [0, 0, 0, 0],
        inReach = [0, 0, 0, 0],
        far = [reach, reach, reach * 3, reach * 3];
      coverNear(grass, plants, px, pz, reach, reach * 3, (e, limit) => {
        for (let j = 0; j < e.length; j += 7) {
          expect(limit).toBe(far[e[j]]);
          seen[e[j]]++;
          if (Math.hypot(e[j + 1] - px, e[j + 3] - pz) <= limit) inReach[e[j]]++;
        }
      });
      const within = (k: number) => {
        let n = 0;
        for (const e of [grass, plants][k].values())
          for (let j = 0; j < e.length; j += 7) if (Math.hypot(e[j + 1] - px, e[j + 3] - pz) <= far[k * 2]) n++;
        return n;
      };
      expect([inReach[0], inReach[2]]).toEqual([within(0), within(1)]);
      // No more than the square of cells around each reach: four entries a cell here.
      const most = (limit: number) => 4 * (2 * Math.ceil(limit / COVER_CELL) + 1) ** 2;
      expect(seen[0]).toBeLessThanOrEqual(most(reach));
      expect(seen[2]).toBeLessThanOrEqual(most(reach * 3));
      expect(seen[2]).toBeGreaterThan(seen[0] * 4);
    }
  });
});

describe("the island woods", () => {
  it("stand where they stood when the ground is changed somewhere else", () => {
    const flat = new Float64Array(GRID.nx * GRID.nz).fill(4),
      cut = flat.slice();
    // A place cut down under the sea, as the dock's pad is.
    const inCut = (x: number, z: number) => x > 480 && x < 660 && z > 60 && z < 220;
    // Beside the cut the slope changes too, so trees within 20 m of it may go.
    const near = (x: number, z: number) => x > 460 && x < 680 && z > 40 && z < 240;
    for (let i = 0; i < cut.length; i++)
      if (inCut(GRID.minX + (i % GRID.nx) * GRID.cell, GRID.minZ + Math.floor(i / GRID.nx) * GRID.cell)) cut[i] = -20;
    const trees = (h: Float64Array) =>
      placeScatter({ ...TEST_HILLS, grid: { ...GRID, h } })
        .filter((t) => !near(t.x, t.z))
        .map((t) => [t.kind, t.x, t.z, t.yaw, t.scale].join());
    const [a, b] = [trees(flat), trees(cut)];
    expect(a.length).toBeGreaterThan(5000);
    expect([b.length, b.filter((t, i) => t !== a[i]).length]).toEqual([a.length, 0]);
  });
});

describe("far plant meshes", () => {
  it("a shrub in reach is placed as whatever draws it at every step of a walk through the far line, either way, from any start, at any step up to the re-placement distance", () => {
    const plantReach = coverFor("low").plantReach,
      plants = packCover(new Map([[0, [[3, 0.5, 0, 0.5, 0.3, 1, 0.9]]]]), plantReach);
    const sizes = Float64Array.from([1, 1, 0.6, 1.6, 0.6, 1.6]),
      matrices = Array.from(sizes, () => new Float32Array(16)),
      grows = Array.from(sizes, () => new Float32Array(4)),
      counts = new Int32Array(6);
    for (const step of [0.25, 1, COVER_STEP])
      for (const away of [true, false])
        for (let start = 0; start < 2; start += 0.125) {
          let placedAt = Infinity;
          for (let walked = 0; walked <= 30; walked += step) {
            const d = away ? 20 + start + walked : 50 - start - walked;
            // As the game does: placed again once the camera is more than COVER_STEP from where it last placed.
            if (Math.abs(d - placedAt) > COVER_STEP) {
              placedAt = d;
              fillCover(
                new Map(),
                plants,
                0.5 + d,
                0.5,
                COVER_REACH,
                plantReach,
                sizes,
                matrices,
                grows,
                counts,
                1,
                PLANT_FAR,
              );
            }
            // The dithered fade (plantKeep): the mesh draws while it is under 1, the far mesh while it is over 0.
            const fade = Math.min(1, Math.max(0, (d - PLANT_FAR) / PLANT_FADE + 0.5));
            if (fade < 1) expect(counts[3], `mesh at ${d} m, placed at ${placedAt} m, step ${step}`).toBe(1);
            if (fade > 0) expect(counts[5], `far mesh at ${d} m, placed at ${placedAt} m, step ${step}`).toBe(1);
          }
        }
  });
});
