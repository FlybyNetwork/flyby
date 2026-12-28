import { setTimeout as sleep } from "node:timers/promises";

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

  async run<T>(owner: string, work: () => Promise<T>): Promise<T> {
    if (!this.#take(owner)) await new Promise<void>((go) => this.#waiting.push({ owner, go }));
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

  #take(owner: string) {
    const mine = this.#running.get(owner) ?? 0;
    if (mine >= this.#each || this.#total >= this.#all) return false;
    this.#running.set(owner, mine + 1);
    this.#total++;
    return true;
  }
}

/** Lets one piece of work run at a time, and whoever waits give up. */
export function oneAtATime(lookMs = 100) {
  let busy = false;
  return async <T>(work: () => Promise<T>, signal?: AbortSignal) => {
    while (busy) await sleep(lookMs, undefined, { signal });
    busy = true;
    try {
      return await work();
    } finally {
      busy = false;
    }
  };
}
