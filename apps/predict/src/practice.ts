// Points instead of XLM, for whoever has not signed in: the session's prices, and no call to the contract.

import { type Bet, deciding, gain, type Price, RUNS_MS, START_MS, stateAt } from "./bets.ts";

export const START = 100;
const LATE_MS = 150;
/** A bet ends at no price that is older, and has to have one to beat so soon after its press. */
const NEAR_MS = 1000;

export class Practice {
  points = START;
  bets: Bet[] = [];

  /** Bets at the latest price. Undefined if too few points are left. */
  bet(up: boolean, stake: number, { price }: Price, now: number, seen: number) {
    if (stake > this.points) return;
    this.points -= stake;
    const bet: Bet = { up, stake, start: price, waits: true, at: now, ends: now + RUNS_MS, state: "open", seen };
    this.bets.push(bet);
    return bet;
  }

  /** Gives new bets their price to beat, ends those whose time is over, and returns these. */
  end(prices: readonly Price[], now: number, seen: number) {
    for (const bet of this.bets.filter(({ waits }) => waits)) {
      const next = prices.find(({ at }) => at >= bet.at + START_MS);
      if (next && next.at <= bet.at + NEAR_MS) Object.assign(bet, { start: next.price, waits: false });
    }
    // The last price before their end may still be on its way.
    const over = this.bets.filter((bet) => bet.state === "open" && now >= bet.ends + LATE_MS);
    for (const bet of over) {
      const end = deciding(prices.filter(({ at }) => at >= bet.ends - NEAR_MS), bet.ends);
      Object.assign(bet, { state: end === undefined || bet.waits ? "back" : stateAt(bet, end), end, ended: seen });
      this.points += { won: bet.stake + gain(bet.stake), back: bet.stake }[bet.state as string] ?? 0;
    }
    return over;
  }

  /** New points, once too few are left for any bet and none are on their way. */
  again(least: number) {
    if (this.points >= least || this.bets.some(({ state }) => state === "open")) return false;
    this.points = START;
    return true;
  }
}
