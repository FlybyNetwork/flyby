// The contract's pricing rules, for the practice board and the odds page.
// `odds.test.ts` holds this to `contract/src/odds.rs`.

import { COLUMN, ROW } from "./market.ts";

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

/** Nothing is sold while the average five-second move is above this many rows. */
export const FASTEST = 8;

/** The table's sides: the formula's chance in percent, milliseconds to wait, and
 * the average five-second move in thousandths of a fifth of a row. */
export const PERCENTS = [0n, 3n, 10n, 25n, 50n, 75n, 100n];
export const WAITS = [1000n, 6000n, 36_000n];
export const LEVELS = [3000n, 8000n, 24_000n];

/** The real chance, in 20 binary places: first for rows the price is not in, then for
 * the one it is in. By percent down, by wait and then level across. */
export const CHANCES = [
  [
    [7141n, 5185n, 13821n, 6472n, 7405n, 18762n, 16618n, 12399n, 34793n],
    [80039n, 33826n, 28957n, 88553n, 32362n, 20339n, 77270n, 27197n, 34793n],
    [80039n, 65825n, 64839n, 112703n, 71050n, 59602n, 108448n, 69540n, 34793n],
    [147297n, 134156n, 161767n, 199288n, 145910n, 158721n, 171738n, 171315n, 222661n],
    [218361n, 280821n, 327086n, 290485n, 349588n, 434078n, 240577n, 402547n, 562755n],
    [266590n, 498736n, 679665n, 354079n, 637912n, 803753n, 450001n, 625489n, 713305n],
    [599347n, 792728n, 897611n, 743425n, 801830n, 839488n, 770879n, 797389n, 818758n],
  ],
  [
    [1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n],
    [26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n],
    [207290n, 248834n, 279620n, 171346n, 272945n, 339314n, 137286n, 209394n, 218673n],
    [207290n, 248834n, 279620n, 171346n, 272945n, 339314n, 137286n, 209394n, 218673n],
    [386587n, 395782n, 475142n, 378562n, 413741n, 471120n, 398984n, 336530n, 374216n],
    [981804n, 766222n, 737125n, 743328n, 620794n, 672809n, 823545n, 652322n, 656715n],
    [994467n, 1007954n, 944589n, 948400n, 871774n, 900198n, 920915n, 896309n, 897400n],
  ],
];

/** Prices here are whole numbers with 8 decimals, as the feed posts them. */
export interface Market {
  price: number;
  /** Average size of a five-second move. */
  level: number;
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

/** Prices the row whose lowest price is `row` rows up, for a column starting in `wait` ms. */
export function price(market: Market, wait: number, row: number): Price {
  const level = max(max(BigInt(market.level), (ROW * 446n) / 1000n), 1n);
  const now = BigInt(market.price);
  const bottom = BigInt(row) * ROW;
  const top = bottom + ROW;
  const inside = bottom <= now && now < top;
  // A price that just moved a lot moves more in the next seconds, and a little
  // further the same way. That would make the row it is in look less likely.
  const [low, high] = [BigInt(market.low), BigInt(market.high)];
  const more = (max(high - low - 2n * level, 0n) * 2000n) / BigInt(5000 + wait);
  const lean = max(-level / 10n, min(level / 10n, (now - (low + high) / 2n) / 5n));
  const [from, moves] = inside ? [now, level] : [now + lean, level + more];
  const start = deviation(moves, wait);
  const spread = max(deviation(moves, COLUMN * 1000), 1n);

  let chance = 0n;
  WEIGHTS.forEach((weight, i) => {
    const at = from + (BigInt(i - 16) * start) / 4n;
    chance += weight * touch(max(max(bottom - at, at - top), 0n), spread);
  });
  chance /= ONE;
  const held = real(inside, chance, wait, level);
  return {
    formula: Number(chance) / Number(ONE),
    real: Number(held) / Number(ONE),
    pays: Number((FAIR * ONE) / held),
  };
}

/** What the board shows: hundredths, or 0 for a square that is not sold. */
export function multiplier(market: Market, wait: number, row: number) {
  if (market.level > FASTEST * Number(ROW)) return 0;
  if (Math.abs(row - Math.floor(market.price / Number(ROW))) > REACH) return 0;
  const { pays } = price(market, wait, row);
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
  const at = (i: number, j: number) => mix(table[i]![j * 3 + k]!, table[i]![j * 3 + k + 1]!, faster);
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
