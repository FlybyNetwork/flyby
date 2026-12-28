/** Lets so much work run at once: some of each owner's, and some of all. The rest waits,
 * and goes in the order it came as places get free. */
export class Turns {
  readonly #each: number;
  readonly #all: number;
  readonly #running = new Map<string, number>();
  #total = 0;
  readonly #waiting: { owner: string; go: () => void }[] = [];

  constructor(each: number, all: number) {
    this.#each = each;
    this.#all = all;
  }

  /** Whoever waits gives up once `signal` says so. */
  async run<T>(owner: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    if (!this.#take(owner)) await this.#turn(owner, signal);
    try {
      return await work();
    } finally {
      this.#total--;
      const left = this.#running.get(owner)! - 1;
      if (left) this.#running.set(owner, left);
      else this.#running.delete(owner);
      // This may have freed the last place of all, or one of its owner's.
      const next = this.#waiting.findIndex((w) => this.#take(w.owner));
      if (next >= 0) this.#waiting.splice(next, 1)[0]!.go();
    }
  }

  #turn(owner: string, signal?: AbortSignal) {
    return new Promise<void>((done, fail) => {
      const leave = () => {
        this.#waiting.splice(this.#waiting.indexOf(mine), 1);
        fail(signal!.reason);
      };
      const mine = { owner, go: () => (signal?.removeEventListener("abort", leave), done()) };
      this.#waiting.push(mine);
      signal?.addEventListener("abort", leave, { once: true });
    });
  }

  #take(owner: string) {
    const mine = this.#running.get(owner) ?? 0;
    if (mine >= this.#each || this.#total >= this.#all) return false;
    this.#running.set(owner, mine + 1);
    this.#total++;
    return true;
  }
}
