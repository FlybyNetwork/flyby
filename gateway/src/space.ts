import { open, readFile, statfs } from "node:fs/promises";
import { join } from "node:path";
import { freeOf } from "./install.ts";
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

/** How often at once one address may ask the faucet for 20 session tokens, however much memory is free. A token stores a megabyte, so this
 * is 30% of the engine's memory. From 8 GB on it stays the same: each request also brings 1,000 of the faucet's TESTUSD, and one address must
 * leave some of that. */
export const giftsFor = (given = ENGINE_MEMORY) => Math.floor((30 * Math.min(bytesOf(given), bytesOf("8G"))) / bytesOf("2G"));

export interface Room {
  freeGb: number;
  /** For how long it lasts if the disk goes on filling as in the last hour. Left out while that can't be told. */
  hoursLeft?: number;
  /** The share of the engine's memory that is in use. Only Linux tells. */
  memory?: number;
}

/** How many tokens could still be stored for before the session takes only cash-outs. */
export const storable = ({ memory = 0 }: Partial<Room> = {}, given = ENGINE_MEMORY) => Math.max(0, ((FULL_MEMORY - memory) * bytesOf(given)) / 1e6);

/** What is left for a session in `dir`. */
export async function roomIn(dir: string, given = ENGINE_MEMORY): Promise<Room & { free: number }> {
  const free = freeOf(await statfs(dir));
  const freeGb = Math.floor(free / 1e9);
  if (process.platform !== "linux") return { free, freeGb };
  const engine = await readFile(join(dir, "chain", "hog-devnode.pid"), "utf8").catch(() => "");
  // An engine that is gone, or a system that does not say.
  const used = engine && (await usedOf(engine.trim(), bytesOf(given)).catch(() => undefined));
  return { free, freeGb, memory: !used ? undefined : Math.round((used / bytesOf(given)) * 1000) / 1000 };
}

const HOUR = 3_600_000;
/** In less than this, what else the disk is used for counts for too much. */
const TELLS_MS = HOUR / 6;

/** Takes what is free on a disk now and then, and says for how many hours it lasts, until only cash-outs are taken. */
export function lasting() {
  let looks: { at: number; free: number }[] = [];
  return (free: number, at = performance.now()) => {
    looks = [...looks.filter((look) => at - look.at <= HOUR), { at, free }];
    const [first] = looks as [{ at: number; free: number }];
    const [took, filled] = [at - first.at, first.free - free];
    if (took < TELLS_MS || filled <= 0) return;
    return Math.max(0, Math.floor((free - FULL_GB * 1e9) / (filled / took) / HOUR));
  };
}

const EXT4 = 0xef53;
/** The engine keeps a file for each block in one folder. On ext4 that folder was full at 8.4 million, with the disk nearly empty. */
const EXT4_BLOCKS = 8_400_000;
/** At full speed. */
const BLOCKS_AN_HOUR = 360_000;

/** What to say of a disk that takes no more blocks long before it is full. Linux does not tell us whether it was made with `large_dir`. */
export function endsEarly(type: number, { blocks, goesIn }: { blocks: number; goesIn: number }, isMember = false) {
  if (type !== EXT4 || (blocks < EXT4_BLOCKS * 0.7 && blocks + goesIn * BLOCKS_AN_HOUR < EXT4_BLOCKS)) return;
  const letsGo = goesIn < Infinity;
  const why = `The ${isMember ? "member" : "session"}'s folder is on ext4. Unless that was made with large_dir, the engine stops for good at about 8.4 million blocks, a day at full speed`;
  if (isMember) return `${why}. It has ${(blocks / 1e6).toFixed(1)} million. ${letsGo ? "With fewer --keep-hours old ones go sooner. " : ""}On a server with Ubuntu, live/member.sh gives a new member a disk that takes them all. Its folder can't move there, so do it before this one signs, or have the operator put the new one in its place`;
  if (letsGo) return `${why}, and this one can get there before enough old ones go. Start it with fewer --keep-hours`;
  return blocks < EXT4_BLOCKS * 0.7 ? `${why}. Use XFS for a session that is to last, or --keep-hours with our build of the engine` : `${why}, and it is past ${EXT4_BLOCKS * 0.7 / 1e6} million. Start a new session on XFS soon`;
}

/** Whether it is time to slow down, and whether to take only cash-outs: a full disk or memory stops the engine for good. */
export const shortOf = ({ freeGb, memory = 0 }: Room) => ({
  low: [
    freeGb < LOW_GB && `Only ${freeGb} GB of disk are left`,
    memory > LOW_MEMORY && `${Math.round(memory * 100)}% of the engine's memory is in use`,
  ].filter(Boolean).join(" and ") || undefined,
  full: freeGb < FULL_GB || memory > FULL_MEMORY,
});
