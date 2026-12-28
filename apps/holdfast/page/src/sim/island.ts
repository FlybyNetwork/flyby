import type { Grid } from "./terrain.ts";
// The island the game is played on: a baked height grid, added to the hills' formula and exactly 0 under the hills.

/** Where the grid lies and how fine it is; heights are metres, sampled bilinearly between nodes. */
export const ISLAND = { minX: -944, minZ: -1026, cell: 4, nx: 513, nz: 513 } as const;
export const SEA = -12;
/** How far under the sea a swimmer's feet hang (rules movement.rs SWIM_DEPTH), and whether a body at feet height `y`
 *  is one (movement.rs swims): in no climb, under that line, or off the ground
 *  at it. A diver on the bed swims. Drawn in the water, not falling or walking. */
export const SWIM_DEPTH = 1.3;
const treadsAt =
  (line: (v: number) => number) =>
  (y: number, grounded: boolean, climbing: boolean): boolean =>
    !climbing && (y < line(SEA - SWIM_DEPTH) || (!grounded && y <= line(SEA - SWIM_DEPTH + 0.02)));
export const treading = treadsAt((v) => v);
/** treading for a height sent as a 32-bit float (another player's record): each line rounded as the height was, so a
 *  body on a line reads as the rules have it, not as the rounding left it. */
export const treadingSent = treadsAt(Math.fround);
export const ISLAND_FILE = "/terrain/island.bin";
/** The FNV-1a hash of the baked file, so another version of it is refused. */
const ISLAND_BAKE = "a774ac44";

/** The dock's level, a quay's height over the sea, and the ground the bake holds at it (min x, max x, min z, max z, on
 *  grid nodes): the shore at the head of the east bay. Its quay runs on east of the pad over the water (src/sim/dock.ts). */
export const DOCK_LEVEL = SEA + 2.4;
export const DOCK_PAD: readonly [number, number, number, number] = [512, 628, 94, 186];

/** The baked file: one little-endian 16-bit height per node, in centimetres, rows of x running along z. */
export function islandGrid(bytes: ArrayBuffer): Grid {
  const cm = new Int16Array(bytes.slice(0, bytes.byteLength & ~1));
  if (bytes.byteLength !== ISLAND.nx * ISLAND.nz * 2)
    throw new Error(`island grid has ${cm.length} heights, not ${ISLAND.nx * ISLAND.nz}`);
  let hash = 0x811c9dc5;
  for (const v of new Uint8Array(bytes)) hash = Math.imul(hash ^ v, 16777619) >>> 0;
  const bake = hash.toString(16).padStart(8, "0");
  if (bake !== ISLAND_BAKE) throw new Error(`the island grid is bake ${bake}, not this version's ${ISLAND_BAKE}`);
  return { ...ISLAND, h: Float64Array.from(cm, (v) => v / 100) };
}
