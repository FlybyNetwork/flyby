import { setTimeout as sleep } from "node:timers/promises";

export interface Clock {
  /** In milliseconds, from any moment on. */
  now(): number;
  /** Rejects as soon as `signal` says so. */
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

/** The computer's. It goes on evenly when somebody sets the time of day. */
export const realClock: Clock = {
  now: () => performance.now(),
  sleep: (ms, signal) => sleep(ms, undefined, { signal }),
};
