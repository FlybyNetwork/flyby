// A garden that grows in the page alone, behind the title while the real one is asleep.

import { around, BEAT_MS, REST, ROUND, SIDE } from "./garden.ts";

const GARDENERS = 5;
/** One seed each in this many beats, as a player may plant. */
const EVERY = 8;

/** One beat, by the contract's rules: every cell looks at one random neighbour, and a plant there moves in onto bare
 * ground, or where it outnumbers the one it finds. */
export function grow(cells: Uint8Array, random: () => number) {
  return cells.map((now, cell) => {
    const near = around(cell, 1).filter((n) => n !== cell);
    // At an edge some of the eight are not there, and nothing comes from them.
    const comer = cells[near[Math.floor(random() * 8)] ?? cell]!;
    if (!comer || comer === now) return now;
    const count = (who: number) => near.filter((n) => cells[n] === who).length;
    return !now || count(comer) > count(now) ? comer : now;
  });
}

export class Pretend {
  cells = new Uint8Array(SIDE * SIDE);
  private beat = 0;
  private next = 0;
  private random: () => number;

  constructor(random = Math.random) {
    this.random = random;
  }

  /** How far its round is, counted as the contract does. */
  get step() {
    return Math.max(0, this.beat - 1);
  }

  /** The garden at `now`, if it has changed, with the seeds planted since. */
  at(now: number) {
    if (now < this.next) return;
    this.next = now + BEAT_MS;
    return this.grow();
  }

  grow() {
    if (this.beat++ === ROUND + REST) {
      this.beat = 1;
      this.cells = new Uint8Array(SIDE * SIDE);
    }
    const seeds: { seat: number; cell: number }[] = [];
    if (this.beat <= ROUND) {
      this.cells = grow(this.cells, this.random);
      const seat = this.beat % EVERY;
      if (seat < GARDENERS) {
        // The best of a few places that caught its eye.
        const gain = (cell: number) => around(cell, 1).filter((near) => this.cells[near] !== seat + 1).length;
        const cell = Array.from({ length: 6 }, () => Math.floor(this.random() * SIDE * SIDE)).reduce((a, b) => (gain(b) > gain(a) ? b : a));
        for (const near of around(cell, 1)) this.cells[near] = seat + 1;
        seeds.push({ seat, cell });
      }
    }
    return { cells: this.cells, seeds };
  }
}
