import { readFileSync } from "node:fs";
import type { Block } from "./arena.ts";

/** Read from the contract, so that this cannot drift from it. */
const source = readFileSync(new URL("../contract/src/arena.rs", import.meta.url), "utf8");
const list = source.slice(source.indexOf("pub const BLOCKS"), source.indexOf("pub const STARTS"));
export const blocks: Block[] = [...list.matchAll(/^    block\(([^)]+)\)/gm)].map((found) => {
  const [x, y, wide, deep, z, tall] = found[1]!.split(",").map(Number) as [number, number, number, number, number, number];
  return { low: { x: x - wide / 2, y: y - deep / 2, z }, high: { x: x + wide / 2, y: y + deep / 2, z: z + tall } };
});
export const starts = [...source.slice(source.indexOf("pub const STARTS")).matchAll(/^    at\((-?\d+), (-?\d+), 0\)/gm)]
  .map((found) => ({ x: Number(found[1]), y: Number(found[2]), z: 0 }));
