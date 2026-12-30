// Lets a session's old blocks go, so that its folder stays about as large however long it runs.
// What contracts store is not in them: the engine has its own snapshots of that.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { load, replaceAside, toText } from "./text.ts";

/** The time to keep blocks for is measured in this many parts. */
const PARTS = 24;
/** A part is counted this often, so that a restart loses no more of it. */
const LOOK_MS = 60_000;
/** Where the engine reads the first block that it has to keep. */
export const KEEP_FROM = "chain/events/keep-from";

interface Kept {
  /** The first block that the engine is still asked for. */
  oldest: number;
  /** The newest block at the end of each part, oldest first. Time counts only while the session runs, so that nothing goes because it was off. */
  marks: number[];
  /** How long each part of `marks` is. */
  partMs?: number;
  /** The milliseconds of the next part that are over. */
  ran?: number;
  /** The last block before which all have been kept for long enough. */
  due: number;
}

export interface NewestOptions {
  /** The session's folder. */
  dir: string;
  /** Without it no more blocks go. */
  hours?: number;
  lookMs?: number;
  tip: () => Promise<number>;
  /** The block from which the session itself reads on after a restart, by what is on the disk. */
  unread: () => number;
  /** A block that the older copy of the engine's index has. Its repair needs all after it. */
  copied: () => number | undefined;
  /** Counts what players won up to this block, for a while, and returns the block it has come to: it can't be counted once they are gone. */
  count: (height: number) => Promise<number>;
  /** Puts the blocks from `from` up to and without `to` elsewhere, for whoever checks the session. */
  pack: (from: number, to: number, signal: AbortSignal) => Promise<void>;
  /** Drops the signatures of the blocks from `from` up to and without `to`. */
  forget: (from: number, to: number, signal: AbortSignal) => Promise<void>;
  onError: (error: unknown) => void;
}

export function startNewest(o: NewestOptions) {
  const [file, keepFrom] = [join(o.dir, "newest.json"), join(o.dir, KEEP_FROM)];
  const asked = () => (existsSync(keepFrom) ? Number(readFileSync(keepFrom, "utf8")) : 1);
  const kept: Kept = existsSync(file) ? load(file) : { oldest: asked(), marks: [], due: asked() };
  const stop = new AbortController();
  const { signal } = stop;

  const partMs = ((o.hours ?? 0) * 3_600_000) / PARTS;
  const lookMs = Math.min(partMs, o.lookMs ?? LOOK_MS);
  // The marks of shorter parts are younger than they would count as.
  if (partMs > (kept.partMs ?? partMs)) Object.assign(kept, { marks: kept.marks.slice(-1), due: kept.oldest });
  if (partMs) kept.partMs = partMs;

  /** Blocks may be due, also after a try that failed. */
  let isDue = false;
  async function look() {
    kept.ran = (kept.ran ?? 0) + lookMs;
    if (kept.ran >= partMs) {
      const tip = await o.tip();
      kept.ran = 0;
      kept.marks.push(tip);
      while (kept.marks.length > PARTS) kept.due = Math.max(kept.due, kept.marks.shift()!);
      isDue = true;
    }
    if (!isDue) return replaceAside(file, toText(kept));
    const oldest = Math.max(kept.oldest, Math.min(kept.due, o.unread(), o.copied() ?? 0));
    if (oldest > kept.oldest) {
      while ((await o.count(oldest - 1)) < oldest - 1) signal.throwIfAborted();
      await o.pack(kept.oldest, oldest, signal);
    }
    kept.oldest = oldest;
    await replaceAside(file, toText(kept));
    // Only now, as from here on they are read from where they were put.
    const from = asked();
    if (from < oldest) {
      await o.forget(from, oldest, signal);
      await replaceAside(keepFrom, String(oldest));
    }
    isDue = false;
  }

  const running = (async () => {
    while (lookMs && !signal.aborted) {
      await sleep(lookMs, undefined, { signal }).then(look).catch((e) => {
        if (!signal.aborted) o.onError(e);
      });
    }
  })();
  return {
    /** The first block whose events and receipts are still there. */
    oldest: () => kept.oldest,
    /** How many hours it has to run until the next ones go. */
    goesIn: () => (partMs ? ((PARTS + 1 - kept.marks.length) * partMs - (kept.ran ?? 0)) / 3_600_000 : Infinity),
    stop: async () => {
      stop.abort();
      await running;
    },
  };
}
