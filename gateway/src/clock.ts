import { setTimeout as sleep } from "node:timers/promises";

export interface Clock {
  /** In milliseconds, from any moment on. */
  now(): number;
  /** The time of day in milliseconds, for what is kept on disk. */
  time(): number;
  /** Rejects as soon as `signal` says so. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** The computer's. It goes on evenly when somebody sets the time of day. */
export const realClock: Clock = {
  now: () => performance.now(),
  time: () => Date.now(),
  sleep: (ms, signal) => sleep(ms, undefined, { signal }),
};

/** Only to wait by: whoever has it can't take the computer's time of day for Stellar's. */
export const stopwatch: Pick<Clock, "now" | "sleep"> = realClock;

/** One whose time of day is Stellar's from its start on, whatever the computer's is set to. `heard` is told when a ledger closed, in seconds,
 * as this one stands still while the computer sleeps. */
export function ledgerClock(time: number) {
  let zero = time - performance.now();
  return {
    ...realClock,
    time: () => Math.floor(zero + performance.now()),
    heard: (closed: number) => {
      const at = closed * 1000 - performance.now();
      if (at > zero) zero = at;
    },
  };
}
