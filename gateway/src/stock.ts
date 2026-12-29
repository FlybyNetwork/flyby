// Keeps the faucet supplied: orders more when it runs low, one order at a time.

import { setTimeout as sleep } from "node:timers/promises";
import { NoAnswer } from "@flyby/sdk";

export interface StockOptions {
  held: () => Promise<bigint>;
  /** Brings more, and returns the number of its arrival, or nothing if no more may come. Calls `queued` once Stellar has it. */
  order: (queued: () => void) => Promise<bigint | undefined>;
  /** The number of the next arrival that the session takes in. */
  due: () => Promise<bigint>;
  /** The number of the newest arrival on Stellar. */
  newest: () => Promise<bigint>;
  /** Order below this much. */
  low: bigint;
  /** Ready with this much, if that is before it is full. */
  enough?: bigint;
  /** When to look again for an order that nobody answered, or that may not be made. */
  lostMs?: number;
  /** When to order again after Stellar did not take one. */
  busyMs?: number;
  roundMs?: number;
  onError: (error: unknown) => void;
}

/** Why Stellar may not have queued it, which it then can soon: too much to do, or another call of the account took its number. */
const isUntaken = (e: unknown) => /TRY_AGAIN_LATER|txBadSeq/.test(String(e)) || (e as { code?: unknown } | null)?.code === -32004;

export function startStock({ held, order, due, newest, low, enough = low, lostMs = 60_000, busyMs = 5000, roundMs = 2000, onError }: StockOptions) {
  let next = 0;
  let busy = false;
  /** Nothing is ordered before the session has this arrival: a link that stands still would let orders pile up. */
  let coming: bigint | undefined;
  /** An order may be on its way that we have no number of, as after a restart. */
  let unsure = true;
  let filled = () => {};
  const full = new Promise<void>((done) => (filled = done));
  const again = (e: unknown, ms: number): never => {
    // From now, as an order can take longer than this to fail.
    next = performance.now() + ms;
    throw e;
  };
  const round = async () => {
    if (busy) return;
    busy = true;
    try {
      for (;;) {
        // Before the balance, which then has what arrived.
        const isHere = coming === undefined || (await due()) > coming;
        const has = await held();
        if (has >= enough) filled();
        if (!isHere || has >= low || performance.now() < next) return;
        coming = undefined;
        if (!unsure) break;
        coming = await newest().catch((e) => again(e, busyMs));
        unsure = false;
      }
      let isQueued = false;
      coming = await order(() => (isQueued = true)).catch((e) => {
        // Also when it was not taken: the one in its way can be an order from before a restart.
        unsure = true;
        return again(e, isQueued || !isUntaken(e) ? lostMs : busyMs);
      });
      if (coming !== undefined) return;
      next = performance.now() + lostMs;
      filled();
    } catch (e) {
      onError(e);
    } finally {
      busy = false;
    }
  };
  void round();
  const timer = setInterval(round, roundMs);
  return {
    /** Waits until there is enough, but not forever: apps can do without. */
    ready: () => Promise.race([full, sleep(lostMs)]),
    stop: () => clearInterval(timer),
  };
}

/** Nobody knows whether a gift came. It may still. */
export class Unsure extends Error {}

/** The faucet gave nothing at all. Its cause says why. */
export class NothingGiven extends Error {}

/** Whether a gift came. A balance that rose would not tell, as other money can arrive meanwhile. */
export async function came(gift: Promise<unknown>, onError: (error: unknown) => void) {
  try {
    await gift;
    return true;
  } catch (e) {
    if (e instanceof NoAnswer) throw new Unsure("Nobody knows whether the gift came", { cause: e });
    onError(e);
    return false;
  }
}
