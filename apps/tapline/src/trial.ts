// A practice round on the board itself, for whoever has not signed in: the session's odds and prices, and points in this
// page instead of a call to the contract.

import { Bets } from "./bets.ts";
import type { Mark } from "./chart.ts";
import { COLUMN, type Heights, inUnits } from "./market.ts";

/** What each square costs, in points. */
export const COSTS = 5;
export const START = 100;

/** What a square that ended says. */
export const ending = (state: "won" | "lost" | "back", paid: number) =>
  ({ won: `Touched, ${paid.toFixed(2)} points back.`, lost: `Missed, ${COSTS} points gone.`, back: "Too few prices came in, so your points are back." })[state];

/** Where this tab keeps its points. A reload and the other board are new pages. */
const POINTS = "tapline-practice";

export class Trial {
  readonly bets: Bets;
  points = START;
  hasTapped = false;
  private kept: number | undefined;
  /** The latest price's time. */
  private at = 0;
  /** Seconds whose prices may be missing. No square ends until they are here. */
  private behind: number[] | undefined;

  constructor(heights: Heights, clock?: () => number) {
    this.bets = new Bets(heights, clock);
  }

  /** Goes on with the points that this tab had. If the other board changed them since, this one's open squares are off:
   * what they cost was given back there. */
  resume() {
    try {
      const kept = Number(sessionStorage.getItem(POINTS) ?? Number.NaN);
      if (!Number.isFinite(kept) || kept < 0 || kept === this.kept) return;
      this.bets.mine.clear();
      this.points = this.kept = kept;
      this.hasTapped = true;
    } catch {
      // A browser that blocks site data starts each page anew.
    }
  }

  /** Keeps the points, with what is on open squares, as those don't outlast the page. */
  keep() {
    const all = this.bets.running.reduce((sum, { stake }) => sum + stake, this.points);
    if (!this.hasTapped || all === this.kept) return;
    const before = this.kept;
    this.resume();
    if (this.kept !== before) return;
    this.kept = all;
    try {
      sessionStorage.setItem(POINTS, String(all));
    } catch {}
  }

  /** Puts points on a square that pays so many hundredths. False if too few are left. */
  tap(column: number, row: number, pays: number) {
    if (this.points < COSTS) return false;
    this.points -= COSTS;
    this.hasTapped = true;
    const { mark } = this.bets.send(column, row, COSTS, (COSTS * pays) / 100);
    const { stake, payout } = mark;
    mark.waits = [];
    this.bets.count(mark, { stake, payout });
    return true;
  }

  /** A price as the session has it. Returns the squares that ended with it, as the contract would have ended them. */
  price(price: number, at: number) {
    this.bets.price(price, at);
    this.at = at;
    return this.ended();
  }

  /** The stream broke. Returns the seconds so far of columns with open squares, for `caughtUp`, and the next one: the
   * page's clock is a little behind the session's. */
  missed(now: number) {
    const columns = [...new Set(this.bets.running.map(({ column }) => column))];
    return (this.behind = columns.flatMap((column) => Array.from({ length: COLUMN }, (_, i) => column * COLUMN + i)).filter((second) => (second - 1) * 1000 <= now));
  }

  /** What the feed has of the seconds from `missed`. Returns the squares that ended, once the latest break is made up for. */
  caughtUp(seconds: number[], bars: { second: number; low: number; high: number }[]) {
    for (const { second, low, high } of bars) this.bets.recall(second, low, high);
    if (seconds === this.behind) this.behind = undefined;
    return this.ended();
  }

  private ended() {
    const { at } = this;
    return this.behind ? [] : this.bets.running.filter((mark) => mark.state === "hit" || at >= (mark.column + 1) * COLUMN * 1000).map((mark) => this.end(mark));
  }

  /** Ends the round: open squares are taken back, with what they cost. */
  stop() {
    for (const { stake } of this.bets.running) this.points += stake;
    this.bets.mine.clear();
  }

  /** New points, once none are left to play with. False while some are on a square, as those may come back. */
  again() {
    if (this.bets.running.length) return false;
    this.points = START;
    return true;
  }

  private end(mark: Mark) {
    const { column, row, stake, payout } = mark;
    const paid = { won: payout, lost: 0, back: stake }[this.bets.outcome(mark)];
    this.points += paid;
    this.bets.settle({ fields: { column: BigInt(column), row: BigInt(row), stake: inUnits(stake), paid: inUnits(paid) } } as Parameters<Bets["settle"]>[0]);
    return { mark, paid };
  }
}
