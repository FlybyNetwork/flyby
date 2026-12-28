// One life in the arena, for whoever steers it: which it is, what they want, and how many calls have said so.

import { STILL, type Wish } from "./rules.ts";

export interface Held { seat: number; life: number }
/** What the contract has of a seat. */
export interface Kept { life: number; call: number; wish: Wish }

export class Life {
  /** The seat, from the stake on: it may still wait for a round. */
  sits?: Held;
  /** None while nobody here plays. */
  held?: Held;
  wish: Wish = STILL;
  call = 0;
  /** The stake was put in from here, so nobody else has steered yet. */
  isNew = false;

  /** Goes on with the life in a seat where its last call left it, whoever made that. Tells whether it did. */
  async take({ seat, life }: Held, read: (seat: number) => Promise<Kept | undefined>) {
    const was = this.isNew ? { life, call: 0, wish: { ...STILL, aim: this.wish.aim } } : await read(seat);
    if (was?.life !== life) return false;
    Object.assign(this, { sits: { seat, life }, held: { seat, life }, call: was.call, wish: was.wish });
    return true;
  }

  /** Whether the life is over that somebody still plays or waits with here, by who sits in its seat now. */
  isGone(sitters: readonly ({ life: number } | undefined)[]) {
    return !!this.sits && sitters[this.sits.seat]?.life !== this.sits.life;
  }

  end() {
    this.sits = this.held = undefined;
    this.isNew = false;
    this.wish = { ...STILL, aim: this.wish.aim };
  }
}
