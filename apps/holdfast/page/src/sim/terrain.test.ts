import { describe, expect, it } from "vitest";
import { TEST_HILLS, gridHeight, terrainHeight, terrainSlope } from "./terrain.ts";

const ground = (x: number, z: number) => terrainHeight(TEST_HILLS, x, z);

describe("terrain", () => {
  it("is flat at the base outside its patch and meets it without a step at the edge", () => {
    expect(ground(0, 0)).toBe(0);
    expect(ground(39.9, 10)).toBe(0);
    for (let z = -90; z <= 90; z += 7) expect(Math.abs(ground(40.2, z))).toBeLessThan(0.02);
  });

  it("has hills worth climbing and nowhere a cliff", () => {
    let top = -Infinity,
      steepest = 0;
    for (let x = 40; x <= 220; x += 1)
      for (let z = -90; z <= 90; z += 1) {
        top = Math.max(top, ground(x, z));
        const [dx, dz] = terrainSlope(ground, x, z);
        steepest = Math.max(steepest, Math.hypot(dx, dz));
      }
    expect(top).toBeGreaterThan(12);
    // Rise over run: 1.6 is about 58 degrees.
    expect(steepest).toBeLessThan(1.6);
    expect(steepest).toBeGreaterThan(0.6);
  });

  it("points its slope uphill", () => {
    const [dx] = terrainSlope(ground, 75, -25);
    expect(dx).toBeGreaterThan(0);
  });
});

describe("a height grid", () => {
  it("samples each cell as the two triangles the ground is drawn with, and holds its edge, as terrain.rs does", () => {
    const g = { minX: -2, minZ: 4, cell: 2, nx: 3, nz: 2, h: [0, 1, 3, 2, 5, -1.5] };
    expect(
      [
        [-2, 4],
        [-1, 5],
        [-0.5, 5.5],
        [1.5, 4.5],
        [2, 6],
        [-9, 4.5],
        [9, 99],
      ].map(([x, z]) => gridHeight(g, x, z)),
    ).toEqual([0, 1.5, 3.25, 3.5, -1.5, 0.5, -1.5]);
  });
});
