import type { Clock } from "../src/clock.ts";

/** A clock that goes on by itself to the next moment somebody sleeps until, as soon as all that could be done before is done.
 * Nothing that uses it may wait for anything real, such as a file or the network. */
export class PretendClock implements Clock {
  /** From now on, as times on disk are compared with it. */
  #now = Date.now();
  #going = false;
  readonly #sleepers: { at: number; wake: () => void }[] = [];

  now = () => this.#now;
  time = this.now;

  /** For what takes time without anybody sleeping. */
  pass(ms: number) {
    this.#now += ms;
  }

  sleep = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((done, fail) => {
      if (signal?.aborted) return fail(signal.reason);
      const leave = () => {
        this.#sleepers.splice(this.#sleepers.indexOf(sleeper), 1);
        fail(signal!.reason);
      };
      // A real one takes a millisecond at least too.
      const sleeper = { at: this.#now + Math.max(ms, 1), wake: () => (signal?.removeEventListener("abort", leave), done()) };
      const later = this.#sleepers.findIndex((s) => s.at > sleeper.at);
      this.#sleepers.splice(later < 0 ? this.#sleepers.length : later, 0, sleeper);
      signal?.addEventListener("abort", leave, { once: true });
      this.#go();
    });

  /** Wakes them one by one: whatever one does comes before the next. */
  #go() {
    if (this.#going || !this.#sleepers.length) return;
    this.#going = true;
    setImmediate(() => {
      this.#going = false;
      const next = this.#sleepers.shift();
      if (next) {
        this.#now = Math.max(this.#now, next.at);
        next.wake();
      }
      this.#go();
    });
  }
}
