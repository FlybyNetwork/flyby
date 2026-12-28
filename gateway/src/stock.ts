// Keeps the faucet supplied: orders more when it runs low, one order at a time.

import { setTimeout as sleep } from "node:timers/promises";
import { NoAnswer } from "@flyby/sdk";

export interface StockOptions {
  held: () => Promise<bigint>;
  /** Brings more, and returns the number of its arrival, or nothing if no more may come. */
  order: () => Promise<bigint | undefined>;
  /** The number of the next arrival that the session takes in. */
  due: () => Promise<bigint>;
  /** The number of the newest arrival on Stellar. */
  newest: () => Promise<bigint>;
  /** Order below this much. */
  low: bigint;
  /** When to look again for an order that nobody answered, or that may not be made. */
  lostMs?: number;
  /** When to order again after Stellar did not take one. */
  busyMs?: number;
  roundMs?: number;
  onError: (error: unknown) => void;
}

/** Stellar did not queue it, so it cannot arrive as well: too much to do, or another call of the account took its number. */
const isUntaken = (e: unknown) => /TRY_AGAIN_LATER|tx_bad_seq/.test(String(e)) || (e as { code?: unknown } | null)?.code === -32004;

export function startStock({ held, order, due, newest, low, lostMs = 60_000, busyMs = 5000, roundMs = 2000, onError }: StockOptions) {
  let next = 0;
  let busy = false;
  /** Nothing is ordered before the session has this arrival: a link that stands still would let orders pile up. */
  let coming: bigint | undefined;
  /** An order may be on its way that we have no number of, as after a restart. */
  let unsure = true;
  let filled = () => {};
  const some = new Promise<void>((done) => (filled = done));
  const again = (e: unknown, ms: number): never => {
    // From now, as an order can take longer than this to fail.
    next = Date.now() + ms;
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
        if (has > 0n) filled();
        if (!isHere || has >= low || Date.now() < next) return;
        coming = undefined;
        if (!unsure) break;
        coming = await newest().catch((e) => again(e, busyMs));
        unsure = false;
      }
      coming = await order().catch((e) => {
        unsure = !isUntaken(e);
        return again(e, unsure ? lostMs : busyMs);
      });
      if (coming !== undefined) return;
      next = Date.now() + lostMs;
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
    /** Waits until there is some, but not forever: apps can do without. */
    ready: () => Promise.race([some, sleep(lostMs)]),
    stop: () => clearInterval(timer),
  };
}

/** Whether a gift came. When nobody heard what became of it the balance tells, and if that has not
 * risen it may still come, so this throws. */
export async function came(give: () => Promise<unknown>, held: () => Promise<bigint>, onError: (error: unknown) => void) {
  const before = await held().catch(() => undefined);
  try {
    await give();
    return true;
  } catch (e) {
    if (!(e instanceof NoAnswer)) {
      onError(e);
      return false;
    }
    if (before !== undefined && (await held()) > before) return true;
    throw e;
  }
}
