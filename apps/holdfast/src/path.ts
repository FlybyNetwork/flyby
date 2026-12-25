// Turns a walk into calls the contract will take, whole and in order.

import { type Block, passes, type Point } from "./arena.ts";

export const whole = (p: Point): Point => ({ x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) });

/** Keeps the corner of a walk that a straight line would cut. */
export class Path {
  sent: Point;
  #last: Point;
  #corners: Point[] = [];
  readonly #blocks: Block[];

  constructor(blocks: Block[], at: Point) {
    this.#blocks = blocks;
    this.sent = this.#last = whole(at);
  }

  /** Called after every tick. */
  walked(at: Point, { rose = false, touched = false } = {}) {
    const now = whole(at);
    // The contract measures each jump from where and when it left the ground.
    if (rose) this.#corners.push(this.#last);
    const from = this.#corners.at(-1) ?? this.sent;
    if (!passes(this.#blocks, from, now)) {
      // Rounding can put a place just inside a wall, where the next tick is not.
      if (!passes(this.#blocks, this.#last, now)) return;
      this.#corners.push(this.#last);
    }
    this.#last = now;
    if (touched) this.#corners.push(now);
  }

  /** The places to send now, in order: corners first. */
  take(): Point[] {
    const places = [...this.#corners.splice(0), this.#last];
    this.sent = this.#last;
    return places;
  }
}

