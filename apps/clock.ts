/** How far the engine's clock is ahead of ours. The price that travelled fastest
 * tells best, unless our clock was set since. */
export function clockGap(known: number, seen: number) {
  return seen < known - 5000 ? seen : Math.max(known, seen);
}

/** The time on the session in milliseconds, told by the prices that arrive with it. */
export function sessionClock() {
  let ahead = Number.NEGATIVE_INFINITY;
  let told = () => {};
  const first = new Promise<void>((done) => { told = done; });
  let isSet = false;
  let set: Promise<void> | undefined;
  return {
    /** Whether `told` is done. */
    get isSet() { return isSet; },
    /** Done once a price has told the time, or if none does for three seconds from the first call on. */
    told: () => (set ??= Promise.race([first, new Promise<void>((done) => setTimeout(done, 3000))]).then(() => { isSet = true; })),
    /** A price of this moment, in the session's nanoseconds, just came in. */
    heard(at: bigint) {
      ahead = clockGap(ahead, Number(at / 1_000_000n) - Date.now());
      told();
    },
    /** Whether a price came in yet. */
    get isTold() { return Number.isFinite(ahead); },
    /** Until the first price our own clock has to do. */
    now: () => Date.now() + (Number.isFinite(ahead) ? ahead : 0),
  };
}
