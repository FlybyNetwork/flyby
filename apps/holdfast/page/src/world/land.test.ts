import { describe, expect, it } from "vitest";
import { landFields, SEA_REACH } from "./land.ts";

// A 21 x 21 grid at 4 m: sea along the west edge, ground rising east, with a gully cut down the middle row.
const nx = 21,
  nz = 21,
  cell = 4,
  h = new Float64Array(nx * nz);
for (let j = 0; j < nz; j++)
  for (let i = 0; i < nx; i++) h[j * nx + i] = i === 0 ? -5 : i * 2 - (j === 10 ? 3 : 0) + Math.abs(j - 10) * 0.2;
const f = landFields({ minX: 0, minZ: 0, cell, nx, nz, h }, 0);

describe("land fields", () => {
  it("measures the way to the sea in metres, capped", () => {
    expect(f.shore[5 * nx]).toBe(0);
    expect(f.shore[5 * nx + 3]).toBeCloseTo(12);
    expect(Math.max(...f.shore)).toBeLessThanOrEqual(SEA_REACH);
  });
  it("calls the gully a hollow and its banks humped", () => {
    expect(f.hollow[10 * nx + 10]).toBeGreaterThan(0);
    expect(f.hollow[9 * nx + 10]).toBeLessThan(f.hollow[10 * nx + 10]);
  });
  it("gathers rain down the gully, most at its foot", () => {
    const gully = Array.from({ length: nx - 1 }, (_, i) => f.flow[10 * nx + i + 1]);
    expect(gully[0]).toBeGreaterThan(gully[nx - 2]);
    expect(gully[0]).toBeGreaterThan(f.flow[3 * nx + 1]);
  });
});
