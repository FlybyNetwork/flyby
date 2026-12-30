// What becomes of a tap, the player's own or another's: sent, open, touched by the line, settled. All of it is here;
// the board, the panel, the sounds and the balance only show it.

import { toBase58 } from "@thruputchain/client";
import type { Mark, Other, Tap } from "./chart.ts";
import { Book } from "./feed.ts";
import { COLUMN, DOLLAR, type Heights, inUnits, outcome, touches } from "./market.ts";
import { colourOf } from "./people.ts";
import type { Event, Square } from "./taps.ts";

type Placed = Extract<Event, { name: "TapEvent" }>;
type Landed = Extract<Event, { name: "LandEvent" }>;
type Settled = Extract<Event, { name: "SettleEvent" }>;

const keyOf = (column: bigint | number, row: bigint | number) => `${column}/${row}`;
const units = (amount: bigint) => Number(amount) / Number(DOLLAR);
/** Less than any stake, but more than sums of dollars are off by. */
const NEXT_TO_NOTHING = 0.001;
/** What a square shows is of all taps on it. */
function sum(mark: Mark) {
  const all = [mark.counts, ...mark.waits];
  mark.stake = all.reduce((sum, { stake }) => sum + stake, 0);
  mark.payout = all.reduce((sum, { payout }) => sum + payout, 0);
}
/** A square that has ended goes this long after its end is certain. */
const SHOWN_MS = 3000;
/** A tap that is still not decided by then, as few are, and a result that is still not there. */
const LAND_MS = 800;
const SETTLE_MS = 3000;
/** From then on the contract gives the stake of an undecided tap back. */
const PATIENCE_MS = 1050;
const URGE_MS = 600;
/** A tap that the session took so long before a read must be in it. */
const READ_MS = 2000;

export class Bets {
  /** This player's, by square. */
  readonly mine = new Map<string, Mark>();
  /** Everyone else's, by square, oldest first. */
  readonly others = new Map<string, Other[]>();
  /** Of each column's rows, for its price range. */
  private heights: Heights;
  private settled = new Set<string>();
  /** By square, the block in which a tap on it last came back, and that of the last tap in what was read. */
  private returned = new Map<string, bigint>();
  private read = new Map<string, bigint>();
  /** Taps of others that are not decided yet, by player and square, oldest first. */
  private waiting = new Map<string, Placed[]>();
  private clock: () => number;
  /** The seconds as the feed's contract keeps them, which is what a settlement goes by. */
  private book = new Book();

  constructor(heights: Heights, clock = () => performance.now()) {
    this.heights = heights;
    this.clock = clock;
  }

  /** What the player's touched squares pay that the session has not paid yet. */
  get coming() {
    let sum = 0n;
    for (const { state, payout, dropped } of this.mine.values()) if (state === "hit" && !dropped) sum += inUnits(payout);
    return sum;
  }

  /** Shows a tap that is on its way: on a square of its own, or on top of what the player has there. */
  send(column: number, row: number, stake: number, payout: number) {
    const key = keyOf(column, row);
    let mark = this.mine.get(key);
    if (!mark || mark.dropped) this.mine.set(key, (mark = { column, row, stake: 0, payout: 0, state: "sending", sent: this.clock(), counts: { stake: 0, payout: 0 }, waits: [] }));
    else mark.added = this.clock();
    const tap: Tap = { stake, payout };
    mark.waits.push(tap);
    sum(mark);
    return { mark, tap };
  }

  /** Takes back a tap that did not land. If it was all there is, the square fades and can be tapped again. */
  drop(mark: Mark, tap?: Tap) {
    if (tap && !mark.waits.includes(tap)) return;
    if (tap && (mark.waits.length > 1 || mark.counts.stake)) {
      mark.waits.splice(mark.waits.indexOf(tap), 1);
      sum(mark);
    } else mark.dropped = this.clock();
  }

  /** The session answered that it has a tap. */
  taken(tap: Tap) {
    tap.taken = this.clock();
  }

  /** The stakes of those that the session is not known to have. */
  get sending() {
    let sum = 0n;
    for (const { waits, dropped } of this.mine.values()) if (!dropped) for (const { came, taken, stake } of waits) if (!came && !taken) sum += inUnits(stake);
    return sum;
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

  /** The session has a tap of this player's, and decides in a moment whether it counts. Undefined if the square is over,
   * or if this was read already. */
  open({ block, fields: { column, row, stake } }: Placed) {
    const key = keyOf(column, row);
    if (this.settled.has(key) || block <= (this.read.get(key) ?? -1n)) return;
    const before = this.mine.get(key);
    const amount = units(stake);
    // One from another page of theirs is not on its way here.
    const tap = before && !before.dropped && before.waits.find((one) => !one.came && one.stake === amount);
    const { mark, tap: known } = tap ? { mark: before, tap } : this.send(Number(column), Number(row), amount, amount);
    known.came = mark.came = this.clock();
    return mark;
  }

  /** What waited on a square of this player's counts, at the odds of now: the event has all that counts there. Undefined if
   * this page shows none, or knew it. */
  land({ fields: { column, row, stake, payout } }: Landed) {
    const mark = this.mine.get(keyOf(column, row));
    const more = units(stake) - (mark?.counts.stake ?? 0);
    if (!mark?.came || mark.dropped || more <= NEXT_TO_NOTHING) return;
    const seen = this.take(mark, more);
    const times = (won: number) => Math.round((won / more) * 100) / 100;
    mark.landed = { seen: times(seen), pays: times(units(payout) - mark.counts.payout) };
    this.count(mark, { stake: units(stake), payout: units(payout) });
    return mark;
  }

  /** Has this much count on a square, and shows how the sum goes there from what was seen. */
  count(mark: Mark, counts: Tap) {
    mark.was = mark.payout;
    mark.counts = counts;
    mark.opened = this.clock();
    if (mark.state === "sending") mark.state = "open";
    sum(mark);
    // Its column may have begun before this page heard of it.
    for (let second = mark.column * COLUMN; second < (mark.column + 1) * COLUMN; second++) this.touch(mark, second);
  }

  /** The oldest taps of so much together no longer wait. Returns what they would have paid by the odds that were seen. */
  private take(mark: Mark, stake: number) {
    let payout = 0;
    while (stake > NEXT_TO_NOTHING && mark.waits[0]?.came) {
      const tap = mark.waits[0];
      // Several taps that were read from the session at once are one here.
      if (tap.stake - stake > NEXT_TO_NOTHING) {
        const part = (tap.payout * stake) / tap.stake;
        tap.stake -= stake;
        tap.payout -= part;
        return payout + part;
      }
      mark.waits.shift();
      stake -= tap.stake;
      payout += tap.payout;
    }
    if (!mark.waits.some(({ came }) => came)) mark.came = undefined;
    return payout;
  }

  /** What waited on a square of this player's does not count. What did before stays; if nothing did, the square can be tapped
   * again at once. Undefined if this page shows none. Else what it would have paid by the odds that were
   * seen, and `since` when the session was heard to have it. */
  refuse({ block, fields: { column, row, stake } }: Settled) {
    this.returned.set(keyOf(column, row), block);
    const mark = this.mine.get(keyOf(column, row));
    if (!mark?.came || mark.dropped) return;
    const [before, since] = [mark.payout, mark.waits.find(({ came }) => came)?.came ?? mark.came];
    this.take(mark, units(stake));
    sum(mark);
    if (!mark.stake) this.mine.delete(keyOf(column, row));
    return { mark, stake: units(stake), payout: before - mark.payout, since };
  }

  /** Of stakes that came back, those that no tap here waits for, as when one came back while the page loaded. */
  unawaited(settlements: Event[]) {
    return settlements.filter((event) => {
      if (event.name !== "SettleEvent" || event.fields.counted) return false;
      const mark = this.mine.get(keyOf(event.fields.column, event.fields.row));
      return !mark || !!mark.dropped || !mark.waits.length;
    });
  }

  /** What the session has of this player's open squares, for whoever may have missed something: more or less than is shown.
   * What was tapped since `asked` may not be in it yet, and the session may have let go of columns before `from`. Returns what is gone,
   * whether something is only older than that, whether a stake came back that lay on top of what counts, and in how many
   * milliseconds to read again, if this can't tell yet what became of a tap. */
  restore(squares: Square[], asked: number, isWhole: boolean, from = 0) {
    const newest = Math.max(...squares.map(({ column }) => column));
    const known = new Map(squares.map((square) => [keyOf(square.column, square.row), square]));
    this.read = new Map(squares.map(({ column, row, tapped }) => [keyOf(column, row), tapped]));
    let isLess = false, again = Infinity;
    const isOldAt = (since: number) => since < asked - READ_MS || ((again = Math.min(again, Math.max(0, since - asked) + READ_MS + 1)), false);
    for (const [key, { column, row, stake, payout, waiting, back }] of known) {
      // This was read before a tap there came back, so it may still have that one.
      if (this.settled.has(key) || (this.returned.get(key) ?? 0n) > back) continue;
      let mark = this.mine.get(key);
      const isNew = !mark || mark.dropped;
      if (!mark || mark.dropped) {
        const sent = this.send(column, row, waiting, waiting);
        mark = sent.mark;
        if (waiting) sent.tap.came = mark.came = this.clock();
        else mark.waits = [];
      }
      // Whatever the session has of what is on its way, it has.
      let more = stake + waiting - mark.counts.stake;
      for (const tap of mark.waits) if ((more -= tap.stake) > -NEXT_TO_NOTHING) tap.came ??= mark.came ??= this.clock();
      if (stake - mark.counts.stake > NEXT_TO_NOTHING) {
        if (!isNew) this.take(mark, stake - mark.counts.stake);
        this.count(mark, { stake, payout });
      }
      // What was heard twice, or undone since, is not there.
      const had = mark.waits.length;
      if (mark.waits.reduce((all, tap) => all + tap.stake, -waiting) > NEXT_TO_NOTHING) {
        const old = new Set(mark.waits.filter(({ came, taken }) => isOldAt(came ?? taken ?? asked)));
        let spare = [...old].reduce((all, tap) => all + tap.stake, -waiting);
        mark.waits = mark.waits.filter((tap) => !(old.has(tap) && spare >= tap.stake - NEXT_TO_NOTHING && ((spare -= tap.stake), true)));
      }
      if (mark.waits.length < had && back > (this.returned.get(key) ?? 0n)) {
        isLess = true;
        this.returned.set(key, back);
      }
      if (!mark.waits.some(({ came }) => came)) mark.came = undefined;
      sum(mark);
    }
    const gone: Mark[] = [];
    let isOld = false;
    if (isWhole) for (const [key, mark] of this.mine) {
      const { state, waits, opened, column } = mark;
      const since = opened ?? mark.came ?? waits.find(({ taken }) => taken)?.taken;
      const isOpen = !mark.dropped && (state === "sending" || state === "open" || state === "hit");
      // One long past is not asked for.
      if (!isOpen || column < newest - 24 || known.has(key) || !isOldAt(since ?? asked) || !since) continue;
      if (column < from) isOld = true;
      else gone.push(mark);
      this.drop(mark);
    }
    return { gone, isOld, isLess, again };
  }

  /** What the market's keeper should have done by now, and anyone may do; `now` is the session's time in milliseconds. */
  overdue(now: number) {
    const clock = this.clock();
    return [...this.mine.values()].flatMap((mark) => {
      const { state, column, waits, ended, dropped, sure, urged } = mark;
      const came = waits.find((tap) => tap.came)?.came;
      if (dropped || sure || (urged && clock - urged < URGE_MS)) return [];
      const call = came ? clock - came >= LAND_MS && (clock - came >= PATIENCE_MS ? "settle" : "land")
        : state !== "sending" && (state === "hit" ? clock - ended! : now - (column + 1) * COLUMN * 1000) >= SETTLE_MS && "settle";
      if (!call) return [];
      mark.urged = clock;
      return [{ column, row: mark.row, call } as const];
    });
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
    // What this page never heard the end of is no part of it.
    mark.waits = [];
    mark.counts = { stake: units(stake), payout: mark.state === "won" ? units(paid) : mark.counts.payout };
    sum(mark);
    // What was green for a while turns, so it is shown as long as any other end.
    if (!wasHit || mark.state !== "won") mark.ended = mark.sure;
    return { mark, wasHit };
  }

  /** Someone else's tap, which is shown once it counts. */
  see(event: Placed | Landed | Settled) {
    const { topics: { player }, fields: { column, row } } = event;
    const id = `${toBase58(player)}/${keyOf(column, row)}`;
    const taps = this.waiting.get(id) ?? [];
    if (event.name === "TapEvent") taps.push(event);
    else if (event.name === "LandEvent") {
      const tap = taps.shift();
      if (tap) this.show(tap);
    } else if (event.fields.counted) taps.length = 0;
    else for (let back = event.fields.stake; back > 0n && taps.length; ) back -= taps.shift()!.fields.stake;
    if (taps.length) this.waiting.set(id, taps);
    else this.waiting.delete(id);
  }

  private show({ topics: { player }, fields: { column, row, stake } }: Placed) {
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
    return outcome((from, seconds) => this.book.range(from, seconds), column, ...this.rangeOf(column, row));
  }

  /** The lowest price of a square, and how far up it goes. */
  private rangeOf(column: number, row: number) {
    const height = this.heights.at(column);
    return [row * height, height] as const;
  }

  /** Whether this second of its column is the first to touch a square. */
  private touch(square: Mark | Other, second: number) {
    if (Math.floor(second / COLUMN) !== square.column) return false;
    if ("state" in square ? square.state !== "open" || square.dropped : square.hit) return false;
    if (!touches(this.book.range(second, 1), ...this.rangeOf(square.column, square.row))) return false;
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
