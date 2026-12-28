// Keeps the faucet supplied: orders more when it runs low, one order at a time.

import { setTimeout as sleep } from "node:timers/promises";

export interface StockOptions {
  held: () => Promise<bigint>;
  /** Brings more, which arrives some seconds after this returns. */
  order: () => Promise<void>;
  /** Order below this much. */
  low: bigint;
  /** How long an order may take before it counts as lost. */
  lostMs?: number;
  /** When to order again after Stellar was too busy to take one. */
  busyMs?: number;
  roundMs?: number;
  onError: (error: unknown) => void;
}

/** After a restart it knows of no order on its way, and may make a second one: more in stock, and nothing lost. */
export function startStock({ held, order, low, lostMs = 60_000, busyMs = 5000, roundMs = 2000, onError }: StockOptions) {
  let next = 0;
  let busy = false;
  let filled = () => {};
  const full = new Promise<void>((done) => (filled = done));
  const round = async () => {
    if (busy) return;
    busy = true;
    try {
      if ((await held()) >= low) return filled();
      if (Date.now() < next) return;
      next = Date.now() + lostMs;
      await order().catch((e) => {
        // Stellar did not queue it, so it cannot arrive as well.
        if (String(e).includes("TRY_AGAIN_LATER")) next = Date.now() + busyMs;
        throw e;
      });
    } catch (e) {
      onError(e);
    } finally {
      busy = false;
    }
  };
  void round();
  const timer = setInterval(round, roundMs);
  return {
    /** Waits for the first order, but not forever: apps can do without. */
    ready: () => Promise.race([full, sleep(lostMs)]),
    stop: () => clearInterval(timer),
  };
}
