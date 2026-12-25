import { readdir, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import { ENGINE_MEMORY } from "./node.ts";

/** The history only grows, and the engine stops when the disk is full. */
const LOW_GB = 10;
/** With less than this no more calls are taken. */
const FULL_GB = 2;
/** Shares of the engine's memory, which stops at some 70% of what it is given. */
const LOW_MEMORY = 0.3;
const FULL_MEMORY = 0.5;

const UNITS = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 };
export function bytesOf(size: string) {
  const [, count, unit] = /^(\d+)([KMGT]?)(?:I?B)?$/.exec(size.toUpperCase()) ?? [];
  if (!count) throw new Error(`Write ENGINE_MEMORY as 4G, not ${size}`);
  return Number(count) * UNITS[unit as keyof typeof UNITS];
}

export interface Room {
  freeGb: number;
  /** The share of its memory that the engine uses, at most. */
  memory: number;
}

/** What is left for a session in `dir`. */
export async function roomIn(dir: string, given = ENGINE_MEMORY): Promise<Room> {
  const { bavail, bsize, files, ffree } = await statfs(dir);
  // Some disks can hold only so many files. A block is two, and about 12 KB.
  const freeGb = Math.floor(Math.min(bavail * bsize, files ? ffree * 6000 : Infinity) / 1e9);
  // A copy of what is stored, and every change since that copy.
  const kept = join(dir, "chain", "ramdb");
  const sizes = await Promise.all((await readdir(kept)).map((name) => stat(join(kept, name)).then((s) => s.size, () => 0)));
  return { freeGb, memory: sizes.reduce((sum, size) => sum + size, 0) / bytesOf(given) };
}

/** Whether it is time to slow down, and whether to take no more calls: a full disk or memory stops the engine for good. */
export const shortOf = ({ freeGb, memory }: Room) => ({
  low: freeGb < LOW_GB ? `Only ${freeGb} GB of disk left` : memory > LOW_MEMORY ? `Up to ${Math.round(memory * 100)}% of the engine's memory is used` : undefined,
  full: freeGb < FULL_GB || memory > FULL_MEMORY,
});
