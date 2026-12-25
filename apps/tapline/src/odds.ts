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
export const LEVELS = [1000n, 3000n, 8000n, 24_000n];

/** The real chance, in 20 binary places: first for rows the price is not in, then for
 * the one it is in. By percent down, by wait and then level across. */
export const CHANCES = [
  [
    [6992n, 8797n, 4624n, 10914n, 1049n, 8527n, 7113n, 20626n, 14778n, 20612n, 10687n, 41492n],
    [32452n, 83538n, 37946n, 32933n, 1049n, 96709n, 35480n, 26029n, 97316n, 87216n, 26039n, 41492n],
    [32452n, 107109n, 60527n, 56234n, 1049n, 108141n, 66235n, 61222n, 97316n, 105803n, 71051n, 41492n],
    [32452n, 151401n, 124308n, 155314n, 1049n, 203038n, 138958n, 148151n, 159445n, 166284n, 171087n, 227973n],
    [32452n, 227045n, 263226n, 339329n, 1049n, 292044n, 357869n, 437706n, 160448n, 234949n, 409072n, 571650n],
    [32452n, 257117n, 504784n, 700526n, 122448n, 326509n, 657334n, 844936n, 273778n, 490958n, 635697n, 732364n],
    [542458n, 573964n, 797208n, 971498n, 730811n, 842526n, 892178n, 917046n, 781857n, 832196n, 872837n, 894561n],
  ],
  [
    [1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n, 1049n],
    [26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n, 26739n],
    [348322n, 355161n, 408351n, 413096n, 343794n, 317794n, 451217n, 433149n, 360205n, 258204n, 222885n, 216451n],
    [348322n, 355161n, 408351n, 413096n, 343794n, 317794n, 451217n, 433149n, 360205n, 258204n, 222885n, 216451n],
    [1048576n, 902901n, 692172n, 676623n, 1047941n, 783087n, 451217n, 489785n, 637207n, 287122n, 261327n, 273389n],
    [1048576n, 980985n, 913060n, 745084n, 1047941n, 804301n, 551360n, 529047n, 731025n, 439536n, 412743n, 459407n],
    [1048576n, 980985n, 941350n, 845891n, 1047941n, 851173n, 833226n, 831282n, 919378n, 808181n, 820446n, 823774n],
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

/** More movement makes other rows likelier, but the one the price is in less so. */
export const assumed = (inside: boolean, level: number) => max(BigInt(level), inside ? 1n : (ROW * 446n) / 1000n);

/** Prices the row whose lowest price is `row` rows up, for a column starting in `wait` ms. */
export function price(market: Market, wait: number, row: number): Price {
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
