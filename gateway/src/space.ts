import { open, readFile, statfs } from "node:fs/promises";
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

/** Where the mappings of this size begin, by Linux's list of what a process has mapped. */
export const mappingsOf = (maps: string, bytes: number) =>
  [...maps.matchAll(/^([0-9a-f]+)-([0-9a-f]+) /gm)]
    .map(([, from, to]) => [parseInt(from!, 16), parseInt(to!, 16)] as const)
    .filter(([from, to]) => to - from === bytes)
    .map(([from]) => from);

/** How many pages of Linux's list are in use. Each has eight bytes, and the two highest bits say that it is in memory, or swapped out. */
export function pagesIn(list: Uint8Array) {
  let count = 0;
  for (let i = 7; i < list.length; i += 8) if (list[i]! & 0xc0) count++;
  return count;
}

const PAGE_SIZE = 6n;
async function pageSize() {
  const facts = await readFile("/proc/self/auxv");
  for (let at = 0; at < facts.length; at += 16) if (facts.readBigUInt64LE(at) === PAGE_SIZE) return Number(facts.readBigUInt64LE(at + 8));
  throw new Error("Linux does not tell the size of its pages");
}

/** How much a process uses of its mapping of this size. Should others have the same size, the fullest counts.
 * `smaps` tells it too, but holds up a process with gigabytes in use for a tenth of a second. Its list of pages is read a piece at a time. */
export async function usedOf(pid: string | number, bytes: number) {
  const starts = mappingsOf(await readFile(`/proc/${pid}/maps`, "utf8"), bytes);
  if (!starts.length) return;
  const page = await pageSize();
  const list = await open(`/proc/${pid}/pagemap`);
  try {
    const piece = Buffer.alloc(65_536);
    let most = 0;
    for (const start of starts) {
      let [at, used] = [(start / page) * 8, 0];
      const end = at + (bytes / page) * 8;
      while (at < end) {
        const { bytesRead } = await list.read(piece, 0, Math.min(piece.length, end - at), at);
        // The process ended.
        if (!bytesRead) return;
        used += pagesIn(piece.subarray(0, bytesRead)) * page;
        at += bytesRead;
      }
      most = Math.max(most, used);
    }
    return most;
  } finally {
    await list.close();
  }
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
  // An engine that is gone, or a system that does not say.
  const used = engine && (await usedOf(engine.trim(), bytesOf(given)).catch(() => undefined));
  return { freeGb, memory: !used ? undefined : Math.round((used / bytesOf(given)) * 1000) / 1000 };
}

/** Whether it is time to slow down, and whether to take only cash-outs: a full disk or memory stops the engine for good. */
export const shortOf = ({ freeGb, memory = 0 }: Room) => ({
  low: [
    freeGb < LOW_GB && `Only ${freeGb} GB of disk are left`,
    memory > LOW_MEMORY && `${Math.round(memory * 100)}% of the engine's memory is in use`,
  ].filter(Boolean).join(" and ") || undefined,
  full: freeGb < FULL_GB || memory > FULL_MEMORY,
});

/** All that the engine of the session in `dir` holds in memory, in bytes. Only Linux tells. */
export async function heldBy(dir: string) {
  const pid = (await readFile(join(dir, "chain", "hog-devnode.pid"), "utf8").catch(() => "")).trim();
  const status = pid && (await readFile(`/proc/${pid}/status`, "utf8").catch(() => ""));
  const kb = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(status)?.[1] ?? 0);
  return kb("RssAnon") ? (kb("RssAnon") + kb("VmSwap")) * 1024 : undefined;
}

/** What the engine may gain before it is worth a start. Beside what contracts store it keeps about a kilobyte for each block and call until then. */
const GROWN_BYTES = 2e9;
/** Whether to start again: never with somebody there, nor while Stellar is away, as a start waits for it. */
export const needsRest = ({ held, fresh, alone, heard }: { held?: number; fresh?: number; alone: boolean; heard: number }) =>
  alone && heard <= 5 && held !== undefined && fresh !== undefined && held - fresh >= GROWN_BYTES;
