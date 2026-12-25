import { readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { ENGINE_MEMORY } from "./node.ts";

/** The history only grows, and the engine stops when the disk is full. */
const LOW_GB = 10;
/** With less than this no calls but cash-outs are taken. */
const FULL_GB = 2;
/** Shares of the engine's memory. It stops with some 70% in use: see `scripts/memory.ts`. */
const LOW_MEMORY = 0.35;
const FULL_MEMORY = 0.55;

const UNITS = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
export function bytesOf(size: string) {
  if (/^0X[0-9A-F]+$/i.test(size)) return Number(size);
  const [, count, unit] = /^(\d+)([KMG]?)(?:I?B)?$/.exec(size.toUpperCase()) ?? [];
  if (!count) throw new Error(`Write ENGINE_MEMORY as 4G, not ${size}`);
  return Number(count) * UNITS[unit as keyof typeof UNITS];
}

/** How much is in use of the mapping of this size, by Linux's list of what a process has mapped.
 * Should others have the same size, the fullest counts. */
export function usedOf(smaps: string, bytes: number) {
  const mappings = smaps.matchAll(new RegExp(`^Size: +${bytes / 1024} kB\\n(?:(?!Size:).*\\n)*?Rss: +(\\d+) kB\\n(?:(?:(?!Size:).*\\n)*?Swap: +(\\d+) kB$)?`, "gm"));
  const used = [...mappings].map(([, kb, swapped = 0]) => (Number(kb) + Number(swapped)) * 1024);
  return used.length ? Math.max(...used) : undefined;
}

export interface Room {
  freeGb: number;
  /** The share of the engine's memory that is in use. Only Linux tells. */
  memory?: number;
}

/** What is left for a session in `dir`. */
export async function roomIn(dir: string, given = ENGINE_MEMORY): Promise<Room> {
  const { bavail, bsize, files, ffree } = await statfs(dir);
  // Some disks can hold only so many files. A block is two, and about 12 KB.
  const freeGb = Math.floor(Math.min(bavail * bsize, files ? ffree * 6000 : Infinity) / 1e9);
  if (process.platform !== "linux") return { freeGb };
  const engine = await readFile(join(dir, "chain", "hog-devnode.pid"), "utf8").catch(() => "");
  const smaps = await readFile(`/proc/${engine.trim()}/smaps`, "utf8").catch(() => "");
  const used = usedOf(smaps, bytesOf(given));
  return { freeGb, memory: used === undefined ? used : Math.round((used / bytesOf(given)) * 1000) / 1000 };
}

/** Whether it is time to slow down, and whether to take only cash-outs: a full disk or memory stops the engine for good. */
export const shortOf = ({ freeGb, memory = 0 }: Room) => ({
  low: [
    freeGb < LOW_GB && `Only ${freeGb} GB of disk are left`,
    memory > LOW_MEMORY && `${Math.round(memory * 100)}% of the engine's memory is in use`,
  ].filter(Boolean).join(" and ") || undefined,
  full: freeGb < FULL_GB || memory > FULL_MEMORY,
});
