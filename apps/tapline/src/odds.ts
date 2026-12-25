// The contract's pricing rules, for the practice board and the odds page.
// `odds.test.ts` holds this to `contract/src/odds.rs`.

import { COLUMN, COLUMNS, ROW } from "./market.ts";

const ONE = 1n << 20n;
export const FAIR = 92n;
export const LEAST = 105;
export const MOST = 2500;
/** Rows sold above and below the price. */
export const REACH = 12;

export const TOUCH = [
  1048576n, 944267n, 841574n, 742036n, 647050n, 557812n, 475272n, 400109n, 332724n, 273247n, 221564n,
  177347n, 140105n, 109222n, 84010n, 63746n, 47710n, 35218n, 25637n, 18401n, 13023n, 9086n, 6249n, 4237n,
  2831n, 1864n, 1210n, 774n, 488n, 303n, 185n, 112n, 66n, 39n, 22n, 13n, 7n, 4n, 2n, 1n, 1n,
];

export const WEIGHTS = [
  35n, 92n, 229n, 532n, 1162n, 2384n, 4595n, 8321n, 14154n, 22618n, 33953n, 47882n, 63433n, 78944n, 92295n,
  101366n, 104586n, 101366n, 92295n, 78944n, 63433n, 47882n, 33953n, 22618n, 14154n, 8321n, 4595n, 2384n,
  1162n, 532n, 229n, 92n, 35n,
];

/** No column that starts within this many seconds after an hour or a half hour is sold, as Bitcoin jumps there. */
export const CLOSED = 60;
/** One that starts with a minute, or a fifth minute, pays for a touch as if it were this many hundredths as likely. */
export const MARKED = [125n, 150n] as const;
export const isSold = (column: number) => (column * COLUMN) % 1800 >= CLOSED;
/** A column that starts at no special time. */
export const ORDINARY = 200;
/** What to say when none is sold from this one on, or nothing. */
export function whyUnsold(column: number, now: number) {
  let next = column;
  while (!isSold(next)) next++;
  const back = (next - COLUMNS) * COLUMN - Math.floor(now / 1000);
  if (next - column >= COLUMNS) return `No squares in the first minute of an hour or half hour, when Bitcoin often jumps. Back in ${back} s`;
}

/** Nothing is sold while the average five-second move is above this many rows. */
export const FASTEST = 8;

/** The table's sides: the formula's chance in percent, milliseconds to wait, and
 * the average five-second move in thousandths of a fifth of a row. */
export const PERCENTS = [0n, 3n, 10n, 25n, 50n, 75n, 100n];
export const WAITS = [1000n, 6000n, 36_000n];
export const LEVELS = [1000n, 3000n, 8000n, 24_000n];

/** The real chance, in 20 binary places: first for rows the price is not in, then for
 * the one it is in. By percent down, by wait and then level across. */
export const CHANCES = [
  [
    [1049n, 8948n, 4011n, 15937n, 11837n, 10099n, 6901n, 21415n, 3419n, 21320n, 11426n, 47218n],
    [27917n, 82785n, 33772n, 30018n, 28226n, 98037n, 32288n, 23688n, 103198n, 82179n, 23881n, 47218n],
    [27917n, 89881n, 56070n, 56975n, 28226n, 102776n, 65065n, 60623n, 103198n, 98413n, 66912n, 47218n],
    [27917n, 134985n, 115691n, 151636n, 28226n, 190876n, 135841n, 141557n, 160642n, 158293n, 162474n, 222302n],
    [27917n, 207115n, 251271n, 330152n, 28226n, 270597n, 340730n, 432179n, 188230n, 226386n, 385222n, 562252n],
    [27917n, 226594n, 477664n, 687135n, 178714n, 310033n, 623326n, 815542n, 375978n, 540046n, 607571n, 715641n],
    [600828n, 594051n, 746414n, 968697n, 875944n, 1032183n, 953388n, 943745n, 921389n, 967494n, 953663n, 945635n],
  ],
  [
    [1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n],
    [26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n],
    [396510n, 380075n, 413400n, 449871n, 415625n, 339214n, 431539n, 467485n, 491314n, 245375n, 207935n, 184132n],
    [396510n, 380075n, 413400n, 449871n, 415625n, 339214n, 431539n, 467485n, 491314n, 245375n, 207935n, 184132n],
    [1048576n, 994922n, 745690n, 714574n, 1028450n, 823909n, 450013n, 467485n, 662143n, 278844n, 232563n, 184132n],
    [1048576n, 1004296n, 934608n, 741635n, 1028450n, 823909n, 565915n, 467485n, 728927n, 380870n, 396467n, 432316n],
    [1048576n, 1004296n, 945751n, 816401n, 1028450n, 846583n, 848720n, 801499n, 924073n, 773140n, 803774n, 798103n],
  ],
];

/** Prices here are whole numbers with 8 decimals, as the feed posts them. */
export interface Market {
  price: number;
  /** Average size of a five-second move. */
  level: number;
  /** The same as its moves over minutes have it, by `LOOKS`: for rows the price is not in. */
  far: number;
  /** The range of the last five seconds. */
  low: number;
  high: number;
}

export interface Price {
  /** The random-walk formula's chance, and the one real prices showed, on the careful side. */
  formula: number;
  real: number;
  /** Hundredths paid per unit staked, before the limits on what is sold. */
  pays: number;
}

/** A price that went far in minutes moves more, either way, than its averages say. For the seconds
 * to look back: the part of that move that counts as an average five-second one. The table was
 * fitted without this, so it only ever lowers what a square pays: also to less than the most, from where it is sold. */
export const LOOKS = [[120, 12], [300, 19]] as const;
/** How far a price went that nobody knows: in halves of the average move that is assumed. */
const UNKNOWN = 5n;

/** More movement makes other rows likelier, but the one the price is in less so. */
export const assumed = (inside: boolean, level: number) => max(BigInt(level), inside ? 1n : (ROW * 446n) / 1000n);

/** What `Market.far` is, given the price at each of `LOOKS`, if there was one. */
export const farOf = (price: number, level: number, then: (number | undefined)[]) =>
  Math.max(...LOOKS.map(([, part], i) =>
    then[i] === undefined ? Number((assumed(false, level) * UNKNOWN) / 2n) : Math.floor(Math.abs(price - then[i]) / part)));

const likelier = (starts: number) => (starts % 60 ? 100n : MARKED[starts % 300 ? 0 : 1]);

/** Prices the row whose lowest price is `row` rows up, for this column, starting in `wait` ms. */
export function price(market: Market, column: number, wait: number, row: number): Price {
  const now = BigInt(market.price);
  const bottom = BigInt(row) * ROW;
  const top = bottom + ROW;
  const inside = bottom <= now && now < top;
  const level = assumed(inside, market.level);
  // A price that just moved a lot moves more in the next seconds, and a little
  // further the same way. That would make the row it is in look less likely.
  const [low, high] = [BigInt(market.low), BigInt(market.high)];
  const more = (max(high - low - 2n * level, 0n) * 2000n) / BigInt(5000 + wait);
  const lean = max(-level / 10n, min(level / 10n, (now - (low + high) / 2n) / 5n));
  const [from, moves] = inside ? [now, level] : [now + lean, level + more];
  let chance = formula(from, moves, wait, bottom);
  const far = BigInt(market.far);
  if (!inside && far > moves) chance = max(chance, formula(from, far, wait, bottom));
  const held = real(inside, chance, wait, level);
  return {
    formula: Number(chance) / Number(ONE),
    real: Number(held) / Number(ONE),
    pays: Number((100n * FAIR * ONE) / (held * likelier(column * COLUMN))),
  };
}

/** The random walk's chance that the price is in the box at some moment of its column. */
function formula(from: bigint, moves: bigint, wait: number, bottom: bigint) {
  const start = deviation(moves, wait);
  const spread = max(deviation(moves, COLUMN * 1000), 1n);
  let chance = 0n;
  WEIGHTS.forEach((weight, i) => {
    const at = from + (BigInt(i - 16) * start) / 4n;
    chance += weight * touch(max(max(bottom - at, at - bottom - ROW), 0n), spread);
  });
  return chance / ONE;
}

/** What the board shows: hundredths, or 0 for a square that is not sold. */
export function multiplier(market: Market, column: number, wait: number, row: number) {
  if (!isSold(column)) return 0;
  if (market.level > FASTEST * Number(ROW)) return 0;
  if (Math.abs(row - Math.floor(market.price / Number(ROW))) > REACH) return 0;
  const { pays } = price(market, column, wait, row);
  return pays >= LEAST && pays <= MOST ? pays : 0;
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

function deviation(level: bigint, ms: number) {
  return (level * BigInt(Math.floor(Math.sqrt(ms * 314_159_265)))) / 1_000_000n;
}

function touch(gap: bigint, spread: bigint) {
  const z = (gap * 8n * ONE) / spread;
  const i = Number(z >> 20n);
  if (i >= TOUCH.length - 1) return 0n;
  return TOUCH[i]! - ((TOUCH[i]! - TOUCH[i + 1]!) * (z % ONE)) / ONE;
}

/** The real chance, given the formula's. `level` is the average five-second move. */
export function real(inside: boolean, chance: bigint, wait: number, level: bigint) {
  const table = CHANCES[Number(inside)]!;
  const [i, along] = between(PERCENTS.map((percent) => percent * ONE), chance * 100n);
  const [j, later] = between(WAITS.map(steps), steps(BigInt(wait)));
  const [k, faster] = between(LEVELS.map(steps), steps((level * 5000n) / ROW));
  const at = (i: number, j: number) => mix(table[i]![j * LEVELS.length + k]!, table[i]![j * LEVELS.length + k + 1]!, faster);
  return mix(mix(at(i, j), at(i, j + 1), later), mix(at(i + 1, j), at(i + 1, j + 1), later), along);
}

/** Nearly the base two logarithm: straight between powers of two. */
function steps(x: bigint) {
  const whole = BigInt(x.toString(2).length - 1);
  return whole * ONE + ((x * ONE) >> whole);
}

/** The knot below `x`, and how far `x` is towards the next. */
function between(knots: bigint[], x: bigint): [number, bigint] {
  x = max(knots[0]!, min(knots.at(-1)!, x));
  const i = Math.max(1, knots.findIndex((knot) => x <= knot)) - 1;
  return [i, ((x - knots[i]!) * ONE) / (knots[i + 1]! - knots[i]!)];
}

const mix = (from: bigint, to: bigint, part: bigint) => (from * (ONE - part) + to * part) / ONE;
