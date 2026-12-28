// A practice round on the board itself, for whoever has not signed in: the session's odds and prices, and points in this
// page instead of a call to the contract.

import { Bets } from "./bets.ts";
import type { Mark } from "./chart.ts";
import { COLUMN, inUnits } from "./market.ts";

/** What each square costs, in points. */
export const COSTS = 5;
export const START = 100;

export class Trial {
  readonly bets: Bets;
  points = START;
  hasTapped = false;

  constructor(row: bigint, clock?: () => number) {
    this.bets = new Bets(row, clock);
  }

  /** Puts points on a square that pays so many hundredths. False if too few are left. */
  tap(column: number, row: number, pays: number) {
    if (this.points < COSTS) return false;
    this.points -= COSTS;
    this.hasTapped = true;
    this.bets.open({ fields: { column: BigInt(column), row: BigInt(row), stake: inUnits(COSTS), payout: (inUnits(COSTS) * BigInt(pays)) / 100n } } as Parameters<Bets["open"]>[0]);
    return true;
  }

  /** A price as the session has it. Returns the squares that ended with it, as the contract would have ended them. */
  price(price: number, at: number) {
    this.bets.price(price, at);
    return this.bets.running.filter((mark) => mark.state === "hit" || at >= (mark.column + 1) * COLUMN * 1000).map((mark) => this.end(mark));
  }

  /** New points, once none are left to play with. */
  again() {
    this.points = START;
  }

  private end(mark: Mark) {
    const { column, row, stake, payout } = mark;
    const paid = { won: payout, lost: 0, back: stake }[this.bets.outcome(mark)];
    this.points += paid;
    this.bets.settle({ fields: { column: BigInt(column), row: BigInt(row), stake: inUnits(stake), paid: inUnits(paid) } } as Parameters<Bets["settle"]>[0]);
    return { mark, paid };
  }
}
