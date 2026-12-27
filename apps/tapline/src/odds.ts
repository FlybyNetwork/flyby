// The contract's pricing rules, for the practice board and the odds page.
// `odds.test.ts` holds this to `contract/src/odds.rs`.

import * as fitted from "./fitted.ts";
import { COLUMN, COLUMNS, type Pair, PAIRS } from "./market.ts";

const ONE = 1n << 20n;
const FINE = 1n << 10n;
const SURE = 10_000n * FINE;
export const LEAST = 105;
export const MOST = 2500;
/** Rows sold above and below the price. */
export const ROWS = 12;

/** No column that starts within this many seconds after an hour or a half hour is sold, as Bitcoin jumps there. */
export const CLOSED = 60;
/** Weekday minutes of the day (UTC), first and how many: just after US shares start to trade, and the last
 * before they stop, in summer and in winter. Nothing is sold. */
export const WILD = [[811, 2], [871, 2], [1199, 1], [1259, 1]] as const;
/** Those in which more is asked: just after, as the closing orders are shown, and as futures start again. */
export const WARY = [[813, 5], [873, 5], [1190, 1], [1250, 1], [1322, 2], [1379, 1], [1382, 2]] as const;
export const isSold = (column: number) => (column * COLUMN) % 1800 >= CLOSED && !isAmong(WILD, column * COLUMN);

function isAmong(minutes: typeof WILD | typeof WARY, starts: number) {
  const minute = Math.floor((starts % 86_400) / 60);
  return !isWeekend(starts) && minutes.some(([first, n]) => minute >= first && minute < first + n);
}
/** The first Unix day was a Thursday. */
const isWeekend = (at: number) => (Math.floor(at / 86_400) + 3) % 7 >= 5;

/** What the pool keeps, in thousandths of a chance, and in ten thousandths on top of it. */
export const EDGE = 15n;
export const THIN = 15n;
/** What `asked` adds, in thousandths: in calm, when the pace just rose, at a whole minute, in the minutes above, and
 * behind a sudden move. */
export const CALM = 400n;
export const RISE = 30n;
export const MARK = 30n;
export const WARIER = 100n;
export const BEHIND = 100n;
/** And in ten thousandths, when the price moves wildly. */
export const WILDER = 100n;
/** A column that starts at no special time: 22 minutes and 25 seconds past noon, on a Thursday. */
export const ORDINARY = (12 * 3600 + 22 * 60 + 25) / COLUMN;
/** What to say when none is sold from this one on, or nothing. */
export function whyUnsold(column: number, now: number) {
  let next = column;
  while (!isSold(next)) next++;
  const back = (next - COLUMNS) * COLUMN - Math.floor(now / 1000);
  if (next - column >= COLUMNS) return `No squares now, as prices often jump at this time. Back in ${back} s`;
}

/** Nothing is sold while an average five-second move is above this many rows. */
export const FASTEST = 8;

/** Seconds to look back to for a price. The first two tell which way it goes, the others how far. */
export const LOOKS = [1, 10, 120, 300, 600, 3600] as const;
/** How far a price is taken to have gone since a time that nobody knows the price at, in the least average moves. */
export const UNKNOWN = [10n, 15n, 22n, 54n] as const;

/** The part of a least average move at which its way counts for half, and how many of them count at most. */
export const HALFWAY = 25n;
export const FURTHEST = 6n;

/** Prices here are whole numbers with 8 decimals, as the feed posts them. */
export interface Market {
  price: number;
  /** Average size of a five-second move, over half a minute and over four. */
  fast: number;
  slow: number;
  /** The range of the last five seconds. */
  low: number;
  high: number;
  /** The price at each of `LOOKS`, where it is known. */
  then: (number | undefined)[];
}

export interface Price {
  /** How often real prices touched a square like this one. */
  chance: number;
  /** Hundredths paid per unit staked, before the limits on what is sold. */
  pays: number;
}

/** Prices the row whose lowest price is `row` rows of this pair up, for this column, starting in `wait` ms. */
export function price(market: Market, column: number, wait: number, row: number, { row: height, more }: Pick<Pair, "row" | "more"> = PAIRS.btc): Price {
  const starts = column * COLUMN;
  const low = BigInt(row) * height;
  const ask = (unknown: readonly bigint[]) => {
    const move = level(market, starts, wait, unknown);
    const found = chance(market, move, starts, wait, low, height);
    return { found, asked: asked(market, move, starts, found, low, height) + (found * more) / 1000n };
  };
  let most = ask(UNKNOWN);
  // More movement makes some rows likelier and others less so: a market nobody knows may have stood still as well.
  if (LOOKS.some((_, i) => i > 1 && market.then[i] === undefined)) {
    const still = ask([0n, 0n, 0n, 0n]);
    if (still.asked > most.asked) most = still;
  }
  return { chance: Number(most.found) / Number(SURE), pays: Number((100n * SURE) / most.asked) };
}

/** What the board shows: hundredths, or 0 for a square that is not sold. */
export function multiplier(market: Market, column: number, wait: number, row: number, pair: Pick<Pair, "row" | "more"> = PAIRS.btc) {
  if (!isSold(column)) return 0;
  if (Math.max(market.fast, market.slow) > FASTEST * Number(pair.row)) return 0;
  // After a gap nobody can tell which way it is going, but who sees prices elsewhere.
  if (market.then[0] === undefined || market.then[1] === undefined) return 0;
  if (Math.abs(row - Math.floor(market.price / Number(pair.row))) > ROWS) return 0;
  const { pays } = price(market, column, wait, row, pair);
  return pays >= LEAST && pays <= MOST ? pays : 0;
}

/** What a square is priced at: its chance and a little more. More still where few such moments were seen, or
 * where they differed most from one time to another. */
function asked(market: Market, level: bigint, starts: number, chance: bigint, low: bigint, height: bigint) {
  const now = BigInt(market.price);
  const moved = moves(market, level);
  const rise = (BigInt(market.fast) * 1000n) / max(BigInt(market.slow), 1n);
  const then = BigInt(market.then[0] ?? market.price);
  const behind = (now < low && now < then) || (now >= low + height && now > then);
  const jump = behind ? ((now > then ? now - then : then - now) * 1000n) / level : 0n;
  let more = EDGE + (max(350n - moved, 0n) * CALM) / 350n;
  more += (min(max(rise - 1250n, 0n), 2000n) * RISE) / 1000n;
  if (starts % 60 === 0) more += MARK;
  if (isAmong(WARY, starts)) more += WARIER;
  more += (min(max(jump - 300n, 0n), 2000n) * BEHIND) / 1000n;
  const wild = (min(max(moved - 3000n, 0n), 1500n) * WILDER) / 1500n;
  return (chance * (1000n + more)) / 1000n + (THIN + wild) * FINE;
}

/** The average move in thousandths of a hundredth of a percent of the price. */
const moves = (market: Market, level: bigint) => (level * 10_000_000n) / max(BigInt(market.price), 1n);

/** The chance that the price touches `low` to a row above it, in parts of `SURE`. */
function chance(market: Market, move: bigint, starts: number, wait: number, low: bigint, height: bigint) {
  const at = kind(starts);
  const spread = deviation(move, path(starts, wait) + (busy(starts) * 6n) / 10n);
  const leaning = lean(market);
  const look = (table: typeof fitted.REACH, part: bigint, up: boolean, gap: bigint) =>
    measured(table, up ? leaning : -leaning, moves(market, move), wait, (gap * 10_000_000n) / max(spread * part, 1n));
  const reached = (up: boolean, gap: bigint) => look(fitted.REACH, fitted.REACHED[at]!, up, gap);
  const held = (up: boolean, gap: bigint) => look(fitted.HOLD, fitted.HELD[at]!, up, gap);
  const now = BigInt(market.price);
  const top = low + height;
  if (now < low) return max(reached(true, low - now) - held(true, top - now), 0n);
  if (now >= top) return max(reached(false, now - top) - held(false, now - low), 0n);
  return max(SURE - held(true, top - now) - held(false, now - low), 0n);
}

/** The five-second move to expect: the two averages, the last seconds' range, how far
 * the price went in minutes, or `unknown` least moves, and the time of the week. */
function level(market: Market, starts: number, wait: number, unknown: readonly bigint[]) {
  const [fast, slow, ms] = [BigInt(market.fast), BigInt(market.slow), BigInt(wait)];
  const base = least(market);
  let move = base;
  fitted.AWAY.forEach((away, i) => {
    const then = market.then[i + 2];
    move += (then === undefined ? base * unknown[i]! : BigInt(Math.abs(market.price - then))) / away;
  });
  move += ((fast - slow) * (fitted.FAST * 1000n - fitted.FADE * ms)) / 1_000_000n;
  move += (max(fast - (slow * 3n) / 2n, 0n) * fitted.BURST) / 1000n;
  move += (BigInt(market.high - market.low) * fitted.RANGE * 10n) / (10_000n + ms);
  const now = starts - Math.ceil(wait / 1000);
  return max((move * fitted.HOURS[Math.floor((now % 86_400) / 3600) + (isWeekend(now) ? 24 : 0)]!) / 100n, 1n);
}

/** The slow average, and a little more: no market rests for long. */
const least = (market: Market) => max(BigInt(market.slow) + BigInt(market.price) / fitted.FLOOR, 1n);

/** Which way the last moves lean, in thousandths: a price that just moved tends to go on, the more so if it
 * had been still, and less so after a jump. */
function lean(market: Market) {
  const base = least(market);
  const far = base * FURTHEST;
  const since = (then: bigint) => max(-far, min(far, BigInt(market.price) - then));
  const way = (went: bigint) => (went * 1000n) / max((went < 0n ? -went : went) + base / HALFWAY, 1n);
  const last = (then?: number) => (then === undefined ? 0n : way(since(BigInt(then))));
  const five = since((BigInt(market.low) + BigInt(market.high)) / 2n);
  const size = (BigInt(market.high - market.low) * 1000n) / base;
  const after = max(0n, min(8000n, size - 2000n));
  const lean1 = fitted.LEAN1 + (fitted.LONE * 1000n) / (1000n + 4n * size) - (fitted.SNAP * after) / 8000n;
  const lean = fitted.LEAN5 * way(five) + lean1 * last(market.then[0]) + fitted.LEAN10 * last(market.then[1]);
  return ((fitted.FAR5 * five * 1000n) / base + lean) / 1000n;
}

/** Where a column that starts then is in its minute, in one of three kinds of minute: any, a fifth or a fifteenth. */
function kind(starts: number) {
  const minute = Math.floor(starts / 60);
  return (Number(minute % 5 === 0) + Number(minute % 15 === 0)) * 12 + Math.floor((starts % 60) / COLUMN);
}

/** The milliseconds that these five seconds count for: the price moves more at some times. */
function busy(starts: number) {
  const part = fitted.PATH[kind(starts)]! * fitted.MINUTES[Math.floor(starts / 60) % 60]!;
  return (BigInt(COLUMN) * part * part) / 100_000n;
}

/** The same for the time until a column starts. */
function path(starts: number, wait: number) {
  const column = COLUMN * 1000;
  let sum = 0n;
  for (let at = starts, left = wait; left > 0; left -= column) {
    at -= COLUMN;
    sum += (busy(at) * BigInt(Math.min(left, column))) / BigInt(column);
  }
  return sum;
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

function deviation(level: bigint, ms: bigint) {
  return (level * BigInt(Math.floor(Math.sqrt(Number(ms) * 314_159_265)))) / 1_000_000n;
}

/** A table's chance at a distance of `gap` hundred thousandths of a spread. */
function measured(table: typeof fitted.REACH, lean: bigint, moves: bigint, wait: number, gap: bigint) {
  const [i, x] = between(fitted.LEANS, max(1000n + lean, 0n));
  const [j, y] = between(fitted.MOVES.map(steps), steps(moves));
  const [k, z] = between(fitted.WAITS.map(steps), steps(BigInt(wait)));
  const [g, w] = between(fitted.GAPS, gap);
  const point = (i: number, j: number, k: number) => {
    const line = table[i]![j]![k]!;
    return mix(BigInt(line[g]!) * FINE, BigInt(line[g + 1]!) * FINE, w);
  };
  const edge = (i: number, j: number) => mix(point(i, j, k), point(i, j, k + 1), z);
  const face = (i: number) => mix(edge(i, j), edge(i, j + 1), y);
  return mix(face(i), face(i + 1), x);
}

/** Nearly the base two logarithm: straight between powers of two. */
function steps(x: bigint) {
  const whole = BigInt(max(x, 1n).toString(2).length - 1);
  return whole * ONE + ((x * ONE) >> whole);
}

/** The knot below `x`, and how far `x` is towards the next. */
function between(knots: readonly bigint[], x: bigint): [number, bigint] {
  x = max(knots[0]!, min(knots.at(-1)!, x));
  const i = Math.max(1, knots.findIndex((knot) => x <= knot)) - 1;
  return [i, ((x - knots[i]!) * ONE) / (knots[i + 1]! - knots[i]!)];
}

const mix = (from: bigint, to: bigint, part: bigint) => (from * (ONE - part) + to * part) / ONE;
