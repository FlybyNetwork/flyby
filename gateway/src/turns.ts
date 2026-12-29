/** Lets so much work run at once: some of each owner's, and some of all. The rest waits,
 * and goes as places get free: the lowest `rank` first, then the owner whose last turn is longest ago, then in the order they came. */
export class Turns {
  readonly #each: number;
  readonly #all: number;
  readonly #running = new Map<string, number>();
  #total = 0;
  /** The turn that each owner had last, for as long as anyone waits. */
  readonly #had = new Map<string, number>();
  #turns = 0;
  readonly #waiting: { owner: string; rank: number; go: () => void }[] = [];

  constructor(each: number, all: number) {
    this.#each = each;
    this.#all = all;
  }

  /** Whoever waits gives up once `signal` says so. */
  async run<T>(owner: string, work: () => Promise<T>, signal?: AbortSignal, rank = 0): Promise<T> {
    signal?.throwIfAborted();
    if (!this.#take(owner)) await this.#turn(owner, rank, signal);
    try {
      return await work();
    } finally {
      this.#total--;
      const left = this.#running.get(owner)! - 1;
      if (left) this.#running.set(owner, left);
      else this.#running.delete(owner);
      // This may have freed the last place of all, or one of its owner's.
      this.#next()?.go();
      if (!this.#waiting.length) this.#had.clear();
    }
  }

  #next() {
    let first: number | undefined;
    const last = (i: number) => this.#had.get(this.#waiting[i]!.owner) ?? 0;
    for (const [i, { owner, rank }] of this.#waiting.entries()) {
      if (first !== undefined && (rank > this.#waiting[first]!.rank || last(i) >= last(first))) continue;
      if (this.#isFree(owner)) first = i;
    }
    if (first === undefined) return;
    const [next] = this.#waiting.splice(first, 1);
    this.#take(next!.owner);
    return next;
  }

  #turn(owner: string, rank: number, signal?: AbortSignal) {
    return new Promise<void>((done, fail) => {
      const leave = () => {
        this.#waiting.splice(this.#waiting.indexOf(mine), 1);
        fail(signal!.reason);
      };
      const mine = { owner, rank, go: () => (signal?.removeEventListener("abort", leave), done()) };
      this.#waiting.splice(this.#waiting.findLastIndex((w) => w.rank <= rank) + 1, 0, mine);
      signal?.addEventListener("abort", leave, { once: true });
    });
  }

  #isFree(owner: string) {
    return (this.#running.get(owner) ?? 0) < this.#each && this.#total < this.#all;
  }

  #take(owner: string) {
    if (!this.#isFree(owner)) return false;
    this.#running.set(owner, (this.#running.get(owner) ?? 0) + 1);
    this.#had.set(owner, ++this.#turns);
    this.#total++;
    return true;
  }
}
