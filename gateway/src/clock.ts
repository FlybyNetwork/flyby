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
