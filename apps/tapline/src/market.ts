import type { Status } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { whenMoved } from "../../moved.ts";
import type { tapline } from "./tapline.ts";

/** Seconds a column lasts, and how many are on sale; see `contract/src/lib.rs`. */
export const COLUMN = 5;
export const COLUMNS = 8;
/** Seconds before a column starts at which its sales end, on every board. More than a price can take from the exchange into
 * the feed's record, or somebody could tap on what is known already. */
export const LEAD = 1;
/** What a player can choose instead of the usual: how many hundredths under the odds shown a tap may still count. With 20
 * or less any fall on its way would have the contract refuse it, see `KEPT`. */
export const SLIPS = [30, 40, 50];
/** What a choice from an earlier visit is now, and how many hundredths it was if it isn't offered any more. */
export function chosen(stored: string | null) {
  const slip = SLIPS.find((one) => String(one) === stored);
  return { slip, gone: slip === undefined ? Number(stored) || 0 : 0 };
}
/** The contract refuses a tap that asks for more than so many hundredths of the odds at its arrival, `KEPT_ODDS` there. */
export const KEPT = 80;
export const mostAsked = (pays: number) => Math.floor((pays * KEPT) / 100);
/** The least odds that a tap still counts at, by those shown. They count at the odds when they land. Usually that is 30% less
 * up to 5 times, and half above, but never less than at 5 times: a longer shot must not end up below a shorter one. */
export const leastFor = (pays: number, slip?: number) =>
  slip !== undefined ? Math.floor((pays * (100 - slip)) / 100) : pays <= 500 ? Math.floor(pays * 0.7) : Math.max(350, Math.floor(pays / 2));
/** A tap lands on the first price that was seen so many milliseconds after it, and goes back if none comes in the second, see `contract/src/lib.rs`. */
export const WAIT = 50;
export const PATIENCE = 1000;
/** What a board is played on. */
export interface Pair {
  /** The session's feed. */
  feed: string;
  name: string;
  /** The least height of a row in a new market, in the feed's units: a hundred millionth of a dollar. Several of the
   * exchanges' smallest steps, or who guesses the next one best would win. */
  row: bigint;
  /** Asked on top of what the odds ask, in thousandths, see `margin` in `odds.ts`. */
  more: bigint;
  /** Asked for every square, in ten thousandths of a sure thing. It weighs most on long shots, whose chance is known least. */
  thin: bigint;
  /** How much of what the odds expect a price that just moved to go on counts, in hundredths. See `lean` in `odds.ts`. */
  lean: bigint;
  /** Asked on top, in thousandths of its chance: all of it for a square that wins one time in three. See `margin` in `odds.ts`. */
  near: bigint;
  /** A square that would pay less than twice the stake pays so many hundredths less of that. */
  likely: bigint;
  /** Asked on top of `thin` in the first minute of an hour and a half hour, for each time that prices move harder then. */
  jumpy: bigint;
  /** The most hundredths that a square pays. */
  most: bigint;
  /** While the average five-second move is more than this, in millionths of the price, squares pay `cut` hundredths less. */
  wild: bigint;
  cut: bigint;
  /** Above this nothing is sold at all. */
  wildest: bigint;
  /** So many hundredths less while the markets that the price is made from are far apart. */
  apart: bigint;
  /** The most dollars that a column may lose on each side of the price, even if its part of the pool is more. */
  mostLost: number;
  /** Decimals its price is shown with. */
  digits: number;
  /** Where the page finds the contract of the market. */
  file: string;
}
/** For test money, so on average players get back about what they stake or a little more. */
export const PAIRS = {
  /** The odds were fitted on this one, in rows of $5, and tested on these. */
  btc: { feed: "BTC/USD", name: "Bitcoin", row: 2n * 100_000_000n, more: 0n, thin: 1n, lean: 50n, near: 0n, likely: 0n, jumpy: 0n, most: 10_000n, wild: 1021n, cut: 5n, wildest: 1540n, apart: 10n, mostLost: 2_500, digits: 2, file: "market.json" },
  /** XLM has no record long enough to fit odds on. `backtest/replay.ts` tests these on what there is. */
  xlm: { feed: "XLM/USD", name: "XLM", row: 1000n, more: 0n, thin: 30n, lean: 50n, near: 0n, likely: 0n, jumpy: 300n, most: 5000n, wild: 691n, cut: 5n, wildest: 990n, apart: 10n, mostLost: 2_000, digits: 6, file: "market-xlm.json" },
} satisfies Record<string, Pair>;
/** The numbers that kept about 20 of every 100, in place of the same ones above. `backtest/replay.ts` plays them with `--tighter`. */
export const TIGHTER = {
  btc: { more: 140n, near: 150n },
  xlm: { more: 150n, thin: 60n, near: 80n, likely: 3n },
} satisfies Record<keyof typeof PAIRS, Partial<Pair>>;
/** A pair as this market has it: one keeps the numbers that it was made with, whatever new ones get. */
export const playedOn = (pair: Pair, { row, share, wildest }: Pick<tapline.v0_1.Config, "row" | "share" | "wildest">): Pair => ({ ...pair, ...share, row, wildest });
/** Which of our odds a market has, as one keeps those that it was made with: what we say of a test is only true of the same odds. */
export function oddsOf(coin: keyof typeof PAIRS, its: Pair) {
  const has = (wanted: Partial<Pair>) => Object.entries({ ...PAIRS[coin], ...wanted }).every(([key, value]) => its[key as keyof Pair] === value);
  return has({}) ? "testnet" : has(TIGHTER[coin]) ? "tighter" : undefined;
}
/** A test dollar, in its smallest unit. */
export const DOLLAR = 10_000_000n;
/** What all taps of a player on one square pay together at most, in dollars. The market has it from here. */
export const MOST_PAYOUT = 500;
/** What a tap can cost, in dollars. */
export const STAKES = [0.1, 1, 5];
/** Rounded down: nobody is shown more than they have. */
export const dollars = (amount: bigint) =>
  `$${(Number(amount / (DOLLAR / 100n)) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const inUnits = (dollars: number) => BigInt(Math.round(dollars * Number(DOLLAR)));
/** What a square pays, exactly: a $0.10 tap can win tenths of a cent. */
export const exactly = (dollars: number) => dollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 3 });

/** The token the game is played in. */
export function dollarOf({ status }: { status: Pick<Status, "tokens"> }) {
  const found = status.tokens.find((t) => t.symbol === "TESTUSD");
  if (!found) throw new Error("This session has no TESTUSD");
  return found;
}

export interface OpenTap {
  column: bigint;
  row: bigint;
  player: ContractAddress;
}

export function tapKey({ column, row, player }: OpenTap) {
  return `${column}/${row}/${toBase58(player)}`;
}

export interface Range {
  low: number;
  high: number;
  complete: boolean;
}

/** A stake that no price touched is lost only if this many of its column's seconds have one. */
export const ENOUGH = 3;

/** Whether a second's prices touched a square. The upper edge belongs to the next one. */
export const touches = ({ low, high, complete }: Range, from: number, row: number) => complete && high >= from && low < from + row;

/** What the contract's `settle` would find: a touch, a miss, or most prices missing. */
export function outcome(range: (from: number, seconds: number) => Range, column: number, low: number, row: number) {
  // Over a gap the whole range would also span prices nobody saw, so look at each second.
  const seen = Array.from({ length: COLUMN }, (_, i) => range(column * COLUMN + i, 1)).filter((r) => r.complete);
  if (seen.some((r) => touches(r, low, row))) return "won";
  return seen.length < ENOUGH ? "back" : "lost";
}

/** Adds a price to those the chart draws. Hidden pages draw nothing, so old ones go here. */
export function remember(prices: { at: number; price: number }[], at: number, price: number) {
  prices.push({ at, price });
  // The one in force may have been read before those that led to it came in.
  if (prices.length > 1 && prices.at(-2)!.at > at) prices.sort((a, b) => a.at - b.at);
  while (prices[0]!.at < at - 30_000) prices.shift();
}

/** What the contract kept of a second, in its units. */
export interface Bar { second: number; low: number; high: number }

/** Adds what the contract kept of some seconds, oldest first and in its units, to the prices that this page heard, and `latest`, the price in force.
 * Of each second the lowest and the highest are missing, unless one was heard that is as far out. */
export function fillIn(prices: { at: number; price: number }[], bars: Bar[], latest?: { at: number; price: number }) {
  if (latest && !prices.some(({ at }) => at === latest.at)) {
    prices.push(latest);
    prices.sort((a, b) => a.at - b.at);
  }
  for (const bar of bars) {
    const [from, low, high] = [bar.second * 1000, bar.low / 1e8, bar.high / 1e8];
    const place = prices.findIndex(({ at }) => at >= from);
    // The page hears a later price by itself.
    if (place < 0) break;
    const heard = prices.slice(place).filter(({ at }) => at < from + 1000).map(({ price }) => price);
    const before = prices[place - 1];
    const ends = [low, high].filter((end) => !heard.some((price) => (end === low ? price <= low : price >= high)));
    // Nobody knows which came first, so it is the one nearer to the line so far.
    const near = before?.price ?? low;
    ends.sort((a, b) => Math.abs(a - near) - Math.abs(b - near));
    const room = Math.min(1000, prices[place]!.at - from);
    const added = ends.map((price, i) => ({ at: from + room * (ends.length > 1 && i ? 0.75 : 0.25), price }));
    // The price in force as a second starts belongs to it too, so the one before ended at a price that both have.
    const start = Math.min(high, Math.max(low, near));
    if (before && before.at >= from - 1000 && before.price !== start) added.unshift({ at: from - 1, price: start });
    prices.splice(place, 0, ...added);
  }
}

/** Reads the `past` seconds before `now` and the running one, and adds what was missed of them. If a read failed it adds the others
 * and then fails, to be asked again: a later `now` leaves out a second that can never be read. */
export async function readMissed(prices: { at: number; price: number }[], now: number, past: number, barsOf: (seconds: number[]) => Promise<Bar[]>, latest: () => Promise<{ at: number; price: number } | undefined>) {
  // Before the seconds, or it could be of one that had no price yet as it was read.
  const [last] = await Promise.allSettled([latest()]);
  const from = Math.floor(now / 1000) - past;
  // The clock is a little behind, so there is one more.
  const kept = await Promise.allSettled(Array.from({ length: past + 2 }, (_, i) => barsOf([from + i])));
  fillIn(prices, kept.flatMap((one) => (one.status === "fulfilled" ? one.value : [])), last.status === "fulfilled" ? last.value : undefined);
  for (const one of [last, ...kept]) if (one.status === "rejected") throw one.reason;
}

/** How high the rows of each column are, in the feed's units. They are set as a column opens, by how much the price moves. */
export class Heights {
  private of = new Map<number, number>();
  private last = -1;
  /** Of the latest column known, which those after it most likely get too. */
  latest: number;

  constructor(least: bigint) {
    this.latest = Number(least);
  }

  has(column: number) {
    return this.of.has(column);
  }

  at(column: number) {
    return this.of.get(column) ?? this.latest;
  }

  set(column: number, height: number) {
    this.of.set(column, height);
    if (column < this.last) return;
    [this.last, this.latest] = [column, height];
    for (const one of this.of.keys()) if (one < column - 100) this.of.delete(one);
  }
}

export function columnAt(ms: number) {
  return Math.floor(ms / 1000 / COLUMN);
}

/** The market that a file beside the page names, or nothing if this session has none. Other failures say nothing of
 * that, so they are thrown, and whoever asks tries again. */
export async function marketIn(file: string) {
  const answer = await fetch(`/${file}`, { cache: "no-store" });
  if (!answer.ok && answer.status !== 404) throw new Error(`/${file} answered ${answer.status}`);
  const text = await answer.text();
  try {
    return JSON.parse(text) as { hub: string; operator: number; app: string };
  } catch {
    // A server may answer with a page of its own instead of 404. What `answer.json()` throws then differs by browser.
  }
}

/** Follows this page's board with the other one, `other`, which can also open later: `file` names it from then on. */
export function followBoth(file: string, other: string | undefined, follow: (other?: string) => () => void) {
  const unfollow = follow(other);
  if (!other) whenMoved(`/${file}`, ({ app }) => {
    unfollow();
    follow(app);
  }, "none yet");
}

/** The bet that a result on the board leads to, with the market it was made in: a later one has other prices. `height` is its row's, in the feed's units. */
export interface Asked { market: string; column: number; row: number; height: number; end?: string }

export const linkTo = ({ market, column, row, height, end }: Required<Asked>, isXlm: boolean) =>
  `/fair-play/?${new URLSearchParams({ ...(isXlm && { board: "xlm" }), market, column: String(column), row: String(row), height: String(height), end })}#check`;

/** Undefined if an address names no bet. */
export function askedIn(search: string): Asked | undefined {
  const asked = new URLSearchParams(search);
  const [column, row, height] = [Number(asked.get("column")), Number(asked.get("row") || NaN), Number(asked.get("height"))];
  if (!column || !height || ![column, row, height].every(Number.isSafeInteger)) return;
  return { market: asked.get("market") ?? "", column, row, height, end: asked.get("end") ?? undefined };
}
