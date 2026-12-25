import type { Block } from "./arena.ts";

/** The arena's blocks, read from the contract's source so that no copy can drift from it. */
export function plan(source: string): Block[] {
  const list = source.slice(source.indexOf("pub const BLOCKS"), source.indexOf("pub const STARTS"));
  return [...list.matchAll(/^    block\(([^)]+)\)/gm)].map((found) => {
    const [x, y, wide, deep, z, tall] = found[1]!.split(",").map(Number) as [number, number, number, number, number, number];
    return { low: { x: x - wide / 2, y: y - deep / 2, z }, high: { x: x + wide / 2, y: y + deep / 2, z: z + tall } };
  });
}
