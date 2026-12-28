import { describe, expect, it } from "vitest";
import { TEST_HILLS, terrainHeight } from "../sim/terrain.ts";
import { groundKind, type GroundSample, leafLitter, streamWater } from "./surface.ts";

const SEA = -12;
const at = (over: Partial<GroundSample>): GroundSample => ({
  slope: 0.05,
  bed: 0,
  path: 0,
  litter: 0,
  shore: 200,
  hollow: 0,
  flow: 0,
  y: 20,
  ...over,
});

describe("the surface underfoot", () => {
  it("is water where the stream stands over its bed, whatever the bed is painted, and the bank beside it is not", () => {
    const s = TEST_HILLS.stream!,
      z = 10,
      mid = s.x + s.wander * Math.sin((z / s.wavelength) * 2 * Math.PI);
    const level = streamWater(TEST_HILLS, mid, z)!,
      bed = terrainHeight(TEST_HILLS, mid, z);
    // The ribbon is level across, a little under half the channel's depth over the middle of the bed.
    expect(level - bed).toBeCloseTo(s.depth * 0.45, 5);
    expect(streamWater(TEST_HILLS, mid + s.width, z)).toBe(level);
    expect(streamWater(TEST_HILLS, mid + s.width * 1.5 + 0.1, z)).toBeNull();
    // At the patch's end the water has run down to the bed: nothing is under it.
    expect(streamWater(TEST_HILLS, mid, TEST_HILLS.maxZ)).toBe(terrainHeight(TEST_HILLS, mid, TEST_HILLS.maxZ));
    // The stream is in the hills only: past their ends its line runs on over dry land, and there is no water on it.
    const along = (zz: number) => s.x + s.wander * Math.sin((zz / s.wavelength) * 2 * Math.PI);
    for (const zz of [TEST_HILLS.maxZ + 0.01, TEST_HILLS.minZ - 0.01, 400, -673])
      for (const dx of [0, s.width, -s.width]) expect(streamWater(TEST_HILLS, along(zz) + dx, zz)).toBeNull();
    expect(streamWater({ ...TEST_HILLS, stream: undefined }, mid, z)).toBeNull();
    // A foot on the bed under the water is in water; stones the water does not cover are stones.
    expect(groundKind(at({ bed: 1, y: bed }), SEA)).toBe("pebbles");
    expect(groundKind(at({ bed: 1, y: bed }), SEA, level)).toBe("water");
    expect(groundKind(at({ bed: 1, y: level - 0.02 }), SEA, level)).toBe("pebbles");
    expect(groundKind(at({ bed: 1, y: level + 0.4 }), SEA, level)).toBe("pebbles");
    expect(groundKind(at({}), SEA, null)).toBe("grass");
  });

  it("is what the ground material paints there", () => {
    expect(groundKind(at({}), SEA)).toBe("grass");
    expect(groundKind(at({ flow: 11, hollow: 2 }), SEA)).toBe("mud");
    // Leaves lie over the grass or mud: they are a layer, not the surface, and there are none on a path.
    expect([
      groundKind(at({ litter: 0.9 }), SEA),
      leafLitter(at({ litter: 0.9 }), SEA),
      leafLitter(at({ litter: 0.9, flow: 11, hollow: 2 }), SEA),
    ]).toEqual(["grass", true, true]);
    expect([leafLitter(at({}), SEA), leafLitter(at({ litter: 0.9, path: 0.8 }), SEA)]).toEqual([false, false]);
    // Under a stream's water the foot is in water: no leaves are heard over it.
    expect([
      leafLitter(at({ litter: 0.9 }), SEA, at({}).y + 0.3),
      leafLitter(at({ litter: 0.9 }), SEA, at({}).y - 0.3),
    ]).toEqual([false, true]);
    expect(groundKind(at({ path: 0.8 }), SEA)).toBe("gravel");
    expect(groundKind(at({ slope: 0.65 }), SEA)).toBe("gravel");
    expect(groundKind(at({ y: SEA + 1.5, shore: 12 }), SEA)).toBe("sand");
    expect(groundKind(at({ slope: 0.95 }), SEA)).toBe("rock");
    expect(groundKind(at({ y: 108, slope: 0.6 }), SEA)).toBe("rock");
    expect(groundKind(at({ bed: 0.9 }), SEA)).toBe("pebbles");
    expect(groundKind(at({ y: SEA - 0.4, shore: 0 }), SEA)).toBe("water");
  });

  it("lets the later layer cover the earlier, as the picture does", () => {
    // Water gathers on the flat only: the same wet gully on a slope is grass.
    expect(groundKind(at({ flow: 11, hollow: 2, slope: 0.5 }), SEA)).toBe("grass");
    // Leaves under a tree on a path are path; a path across the beach is sand; a stream bed through anything is pebbles.
    expect(groundKind(at({ litter: 0.9, path: 0.8 }), SEA)).toBe("gravel");
    expect(groundKind(at({ path: 0.8, y: SEA + 1.5, shore: 12 }), SEA)).toBe("sand");
    expect(groundKind(at({ bed: 0.9, flow: 11, hollow: 2, litter: 1, slope: 0.95 }), SEA)).toBe("pebbles");
    // Sand stops 4.5 m above the sea, 90 m inland and on a steep shore; just under each limit it is still sand.
    expect([
      groundKind(at({ y: SEA + 5, shore: 12 }), SEA),
      groundKind(at({ y: SEA + 1.5, shore: 95 }), SEA),
      groundKind(at({ y: SEA + 1.5, shore: 12, slope: 0.62 }), SEA),
    ]).toEqual(["grass", "grass", "gravel"]);
    expect([
      groundKind(at({ y: SEA + 2.5, shore: 12 }), SEA),
      groundKind(at({ y: SEA + 1.5, shore: 50 }), SEA),
      groundKind(at({ y: SEA + 1.5, shore: 12, slope: 0.4 }), SEA),
    ]).toEqual(["sand", "sand", "sand"]);
  });
});
