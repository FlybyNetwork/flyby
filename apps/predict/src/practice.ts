// Points instead of XLM, for whoever has not signed in: the session's prices, and no call to the contract.

import { type Bet, deciding, gain, MOST_OPEN, type Price, RUNS_MS, STALE_MS, START_BY_MS, START_MS, stateAt } from "./bets.ts";

export const START = 100;
const LATE_MS = 150;

export class Practice {
  points = START;
  bets: Bet[] = [];

  /** Whether no more bets can be open. One whose time is over counts no more, though its end isn't told yet. */
  isFull = (now: number) => this.bets.filter(({ state, ends }) => state === "open" && now < ends).length >= MOST_OPEN;

  /** Bets at the latest price. Undefined if too few points are left, or too many bets are open. */
  bet(up: boolean, stake: number, { price }: Price, now: number, seen: number) {
    if (stake > this.points || this.isFull(now)) return;
    this.points -= stake;
    const bet: Bet = { up, stake, start: price, waits: true, at: now, ends: now + RUNS_MS, state: "open", seen };
    this.bets.push(bet);
    return bet;
  }

  #waiting = () => this.bets.filter(({ waits, state }) => waits && state === "open");

  /** Gives back the bets that still wait for their price to beat, once the page has missed prices, and returns them. */
  missed(seen: number) {
    const lost = this.#waiting();
    for (const bet of lost) {
      Object.assign(bet, { state: "back", ended: seen });
      this.points += bet.stake;
    }
    return lost;
  }

  /** Gives new bets their price to beat, ends those whose time is over, and returns these. */
  end(prices: readonly Price[], now: number, seen: number) {
    for (const bet of this.#waiting()) {
      // The contract takes the newest price that came after the press, and looks again as long later if there is none.
      for (let by = bet.at + START_MS; by < bet.at + START_BY_MS; by += START_MS) {
        // Until a later one is here, a newer one may still be on its way.
        if (now < bet.ends + LATE_MS && !prices.some(({ at }) => at >= by)) break;
        const newest = prices.findLast(({ at }) => at > bet.at && at <= by);
        if (!newest) continue;
        Object.assign(bet, { start: newest.price, waits: false });
        break;
      }
    }
    // The last price before their end may still be on its way.
    const over = this.bets.filter((bet) => bet.state === "open" && now >= bet.ends + LATE_MS);
    for (const bet of over) {
      const end = bet.waits ? undefined : deciding(prices.filter(({ at }) => at >= bet.ends - STALE_MS), bet.ends);
      Object.assign(bet, { state: end === undefined ? "back" : stateAt(bet, end), end, ended: seen });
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
