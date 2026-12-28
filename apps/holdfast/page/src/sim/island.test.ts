import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DOCK_LEVEL, DOCK_PAD, SEA, SWIM_DEPTH, islandGrid, treading } from "./island.ts";
import { TEST_HILLS, terrainHeight } from "./terrain.ts";

const b = readFileSync(new URL("../../../public/terrain/island.bin", import.meta.url));

describe("the island", () => {
  it("refuses a file of the right size that is not this version's", () => {
    const other = new Uint8Array(b);
    other[1000] ^= 1;
    expect(() => islandGrid(other.buffer)).toThrow(/not this version's/);
  });

  it("is level at the dock's height all over the ground the dock stands on", () => {
    const land = { ...TEST_HILLS, grid: islandGrid(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)) },
      [x0, x1, z0, z1] = DOCK_PAD;
    let off = 0;
    for (let x = x0; x <= x1; x++)
      for (let z = z0; z <= z1; z++) off = Math.max(off, Math.abs(terrainHeight(land, x, z) - DOCK_LEVEL));
    expect(off).toBeLessThan(0.006);
  });
});

describe("a swimmer, as the page tells one", () => {
  it("is a body in no climb under the float line, or off the ground at it: drawn in the water, a diver on the bed too", () => {
    const float = SEA - SWIM_DEPTH;
    expect([
      treading(float, false, false),
      treading(float - 1, false, false),
      treading(float + 0.5, false, false),
    ]).toEqual([true, true, false]);
    expect([treading(float, true, false), treading(float, false, true), treading(float - 1, false, true)]).toEqual([
      false,
      false,
      false,
    ]);
    expect(
      [treading(float - 1, true, false), treading(float + 0.5, true, false)],
      "a diver on the bed swims; a wader does not",
    ).toEqual([true, false]);
  });
});
