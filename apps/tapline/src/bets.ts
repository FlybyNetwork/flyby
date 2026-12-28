// What becomes of a tap, the player's own or another's: sent, open, touched by the line, settled. All of it is here;
// the board, the panel, the sounds and the balance only show it.

import { toBase58 } from "@thruputchain/client";
import type { Mark, Other } from "./chart.ts";
import { Book } from "./feed.ts";
import { COLUMN, DOLLAR, inUnits, outcome, touches } from "./market.ts";
import { colourOf } from "./people.ts";
import type { decodeTap } from "./taps.ts";

type Event = NonNullable<ReturnType<typeof decodeTap>>;
type Placed = Extract<Event, { name: "TapEvent" }>;
type Settled = Extract<Event, { name: "SettleEvent" }>;

const keyOf = (column: bigint | number, row: bigint | number) => `${column}/${row}`;
const units = (amount: bigint) => Number(amount) / Number(DOLLAR);
/** A square that has ended goes this long after its end is certain. */
const SHOWN_MS = 3000;

export class Bets {
  /** This player's, by square. */
  readonly mine = new Map<string, Mark>();
  /** Everyone else's, by square, oldest first. */
  readonly others = new Map<string, Other[]>();
  /** A row's, in the feed's units. */
  height: number;
  private settled = new Set<string>();
  private clock: () => number;
  /** The seconds as the feed's contract keeps them, which is what a settlement goes by. */
  private book = new Book();

  constructor(row: bigint, clock = () => performance.now()) {
    this.height = Number(row);
    this.clock = clock;
  }

  /** What the player's touched squares pay that the session has not paid yet. */
  get coming() {
    let sum = 0n;
    for (const { state, payout, dropped } of this.mine.values()) if (state === "hit" && !dropped) sum += inUnits(payout);
    return sum;
  }

  /** Whether the player saw any of their taps end. */
  get anyEnded() {
    return this.settled.size > 0;
  }

  /** Shows a tap that is on its way. */
  send(column: number, row: number, stake: number, payout: number) {
    const mark: Mark = { column, row, stake, payout, state: "sending" };
    this.mine.set(keyOf(column, row), mark);
    return mark;
  }

  /** Takes back a tap that did not land. It fades, and its square can be tapped again. */
  drop(mark: Mark) {
    mark.dropped = this.clock();
  }

  /** Whether the player's tap is on a square. */
  has(column: number, row: number) {
    const mark = this.mine.get(keyOf(column, row));
    return !!mark && !mark.dropped;
  }

  /** The player's taps that count, those that end first in front. */
  get running() {
    return [...this.mine.values()].filter(({ state, dropped }) => !dropped && (state === "sending" || state === "open" || state === "hit")).sort((a, b) => a.column - b.column || b.row - a.row);
  }

  /** The session took a tap of this player's. Undefined if it was known, or has been settled since. */
  open({ fields: { column, row, stake, payout } }: Placed) {
    const key = keyOf(column, row);
    const before = this.mine.get(key);
    if (this.settled.has(key) || (before && !before.dropped && before.state !== "sending")) return;
    const mark: Mark = { column: Number(column), row: Number(row), stake: units(stake), payout: units(payout), state: "open", opened: this.clock() };
    this.mine.set(key, mark);
    // Its column may have begun before this page heard of it.
    for (let second = mark.column * COLUMN; second < (mark.column + 1) * COLUMN; second++) this.touch(mark, second);
    return mark;
  }

  /** The session settled a tap of this player's. Undefined if this page shows no such square, or knew it. */
  settle({ fields: { column, row, stake, paid } }: Settled) {
    const key = keyOf(column, row);
    this.settled.add(key);
    const mark = this.mine.get(key);
    if (!mark || mark.sure) return;
    const wasHit = mark.state === "hit";
    mark.state = paid === 0n ? "lost" : paid === stake ? "back" : "won";
    mark.sure = this.clock();
    // What was green for a while turns, so it is shown as long as any other end.
    if (!wasHit || mark.state !== "won") mark.ended = mark.sure;
    return { mark, wasHit };
  }

  /** Someone else's tap. */
  see({ topics: { player }, fields: { column, row, stake } }: Placed) {
    const key = keyOf(column, row);
    const there = this.others.get(key) ?? [];
    const who = toBase58(player);
    if (there.some((one) => one.player === who)) return;
    const other: Other = { player: who, colour: colourOf(player), column: Number(column), row: Number(row), stake: units(stake), at: this.clock() };
    this.others.set(key, [...there, other]);
    for (let second = other.column * COLUMN; second < (other.column + 1) * COLUMN; second++) this.touch(other, second);
  }

  /** A price as the session has it, in the feed's units and milliseconds. Returns the player's squares it touched. */
  price(price: number, at: number) {
    this.book.push(price, at);
    return this.touches(Math.floor(at / 1000));
  }

  /** What the contract kept of a second that this page heard only a part of, or nothing. */
  recall(second: number, low: number, high: number) {
    this.book.widen(second, low, high);
    return this.touches(second);
  }

  private touches(second: number) {
    const touched = [...this.mine.values()].filter((mark) => this.touch(mark, second));
    for (const there of this.others.values()) for (const one of there) this.touch(one, second);
    return touched;
  }

  /** What the contract would make of a tap, by the prices that this page heard. */
  outcome({ column, row }: Mark) {
    return outcome((from, seconds) => this.book.range(from, seconds), column, row * this.height, this.height);
  }

  /** Whether this second of its column is the first to touch a square. */
  private touch(square: Mark | Other, second: number) {
    if (Math.floor(second / COLUMN) !== square.column) return false;
    if ("state" in square ? square.state !== "open" || square.dropped : square.hit) return false;
    if (!touches(this.book.range(second, 1), square.row * this.height, this.height)) return false;
    if ("state" in square) {
      square.state = "hit";
      square.ended = this.clock();
    } else square.hit = this.clock();
    return true;
  }

  /** Forgets what has been shown for long enough; `now` is the session's time in milliseconds. */
  sweep(now: number) {
    for (const [key, { ended, sure, dropped }] of this.mine) {
      if (dropped ? this.clock() - dropped > SHOWN_MS : sure && this.clock() - Math.max(sure, ended!) > SHOWN_MS) this.mine.delete(key);
    }
    for (const [key, [first]] of this.others) {
      if (now > (first!.column + 1) * COLUMN * 1000 + SHOWN_MS) this.others.delete(key);
    }
  }
}
